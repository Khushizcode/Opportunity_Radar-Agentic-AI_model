import { NextRequest } from "next/server";
import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import { createLimiter } from "@/lib/concurrency";
import {
  extractAndMatchOpportunities,
  triageSearchResults,
  understandStudentProfile,
} from "@/lib/gemini";
import {
  daysAgoISO,
  extractHostname,
  formatDateISO,
  matchTrustedSource,
  slugifyKeyword,
  validateAndRankOpportunities,
} from "@/lib/radar-utils";
import {
  TinyFishError,
  tinyfishFetchUrls,
  tinyfishSearch,
  type TinyFishSearchResult,
} from "@/lib/tinyfish";
import type {
  Opportunity,
  RadarSSEEvent,
  SourceStatus,
} from "@/lib/types";

const EXCLUDE_OPEN_WEB_DOMAINS = [
  "instagram.com",
  "facebook.com",
  "x.com",
  "twitter.com",
  "linkedin.com",
  "youtube.com",
  "reddit.com",
  "pinterest.com",
  "quora.com",
  "medium.com",
];

function formatFriendlyError(err: unknown): { message: string; code?: number } {
  if (err instanceof TinyFishError) {
    return { message: err.friendlyMessage, code: err.status };
  }
  const raw = err instanceof Error ? err.message : String(err);
  if (/401|403|api[_ ]?key/i.test(raw)) {
    return { message: "Your API key looks wrong", code: 401 };
  }
  if (/503|504|UNAVAILABLE|DEADLINE_EXCEEDED|high demand/i.test(raw)) {
    return {
      message: "Gemini is temporarily busy right now. Please try again in a few seconds.",
      code: 503,
    };
  }
  if (/429|rate limit|quota|resource.*exhausted/i.test(raw)) {
    return { message: "Too many requests, wait a minute", code: 429 };
  }
  if (/402|credit|allowance/i.test(raw)) {
    return { message: "Daily free limit reached", code: 402 };
  }
  if (/fetch|network|abort|timeout|enotfound|econnrefused/i.test(raw)) {
    return { message: "Couldn't reach TinyFish" };
  }
  return { message: "Something went wrong while scanning opportunities. Please try again." };
}

export async function POST(req: NextRequest) {
  let body: {
    lookingFor?: string;
    profile?: string;
    categories?: string[];
  };

  try {
    body = await req.json();
  } catch {
    return new Response(JSON.stringify({ error: "Invalid request body" }), {
      status: 400,
      headers: { "Content-Type": "application/json" },
    });
  }

  const lookingFor = (body.lookingFor || "").trim();
  const profile = (body.profile || "").trim();
  const requestedCategories = Array.isArray(body.categories)
    ? body.categories.filter((c): c is OpportunityCategory =>
        (ALL_CATEGORIES as string[]).includes(c)
      )
    : [];

  if (!lookingFor) {
    return new Response(
      JSON.stringify({ error: "Please describe what you are looking for." }),
      { status: 400, headers: { "Content-Type": "application/json" } }
    );
  }

  const encoder = new TextEncoder();

  const stream = new ReadableStream({
    async start(controller) {
      const send = (event: RadarSSEEvent) => {
        controller.enqueue(
          encoder.encode(`data: ${JSON.stringify(event)}\n\n`)
        );
      };

      try {
        const today = formatDateISO(new Date());
        const afterDate = daysAgoISO(60);

        // STEP 1: UNDERSTAND (Gemini)
        send({
          type: "step",
          step: "understanding",
          message: "Understanding your profile & goals...",
        });

        const understanding = await understandStudentProfile({
          lookingFor,
          profile,
          selectedCategories: requestedCategories,
          today,
        });

        console.log("[Radar][Step 1] Understanding:", {
          categories: understanding.categories,
          keywords: understanding.keywords,
          level: understanding.level,
          location_preference: understanding.location_preference,
          search_queries: understanding.search_queries,
        });

        send({ type: "understanding", data: understanding });

        // Select active sources based on categories
        const activeCategories = new Set(understanding.categories);
        const activeSources = TRUSTED_SOURCES.filter((s) =>
          activeCategories.has(s.category)
        );
        const includeDomains = Array.from(
          new Set(activeSources.map((s) => s.domain))
        );

        // STEP 2: GATHER (A: Search + B: Listing URLs)
        send({
          type: "step",
          step: "searching",
          message: `Searching ${activeSources.length} trusted sites...`,
        });

        const searchPromises: Promise<TinyFishSearchResult[]>[] = [];

        for (const q of understanding.search_queries) {
          searchPromises.push(
            tinyfishSearch({
              query: q,
              location: "IN",
              language: "en",
              after_date: afterDate,
              include_domains: includeDomains,
            }).catch((err) => {
              if (err instanceof TinyFishError && (err.status === 401 || err.status === 402)) {
                throw err;
              }
              console.warn(`[Radar][Step 2A] Search failed for "${q}":`, err);
              return [];
            })
          );
        }

        // One extra open-web search with the best query
        const bestQuery = understanding.search_queries[0] || lookingFor;
        searchPromises.push(
          tinyfishSearch({
            query: bestQuery,
            location: "IN",
            language: "en",
            after_date: afterDate,
            exclude_domains: EXCLUDE_OPEN_WEB_DOMAINS,
          }).catch((err) => {
            if (err instanceof TinyFishError && (err.status === 401 || err.status === 402)) {
              throw err;
            }
            console.warn(`[Radar][Step 2A] Open-web search failed:`, err);
            return [];
          })
        );

        // B) Listing URLs + Internshala keyword URLs
        const listingUrls = activeSources.map((s) => s.url);
        const internshalaKeywordUrls: string[] = [];
        if (activeCategories.has("Internships")) {
          for (const kw of understanding.keywords.slice(0, 2)) {
            const slug = slugifyKeyword(kw);
            if (slug) {
              internshalaKeywordUrls.push(
                `https://internshala.com/internships/${slug}-internship/`
              );
            }
          }
        }

        const searchBatches = await Promise.all(searchPromises);
        const mergedByUrl = new Map<string, TinyFishSearchResult>();
        const domainCounts = new Map<string, number>();

        for (const batch of searchBatches) {
          for (const item of batch) {
            if (!item.url || mergedByUrl.has(item.url)) continue;
            const host = extractHostname(item.url);
            const count = domainCounts.get(host) ?? 0;
            if (count >= 3) continue; // max 3 URLs per domain
            domainCounts.set(host, count + 1);
            mergedByUrl.set(item.url, item);
          }
        }

        const mergedSearchResults = Array.from(mergedByUrl.values());
        console.log(
          `[Radar][Step 2] Search results found (merged & capped): ${mergedSearchResults.length}`
        );

        // STEP 3: TRIAGE SEARCH RESULTS (Gemini)
        const triaged = await triageSearchResults({
          results: mergedSearchResults,
          keywords: understanding.keywords,
          today,
        });
        console.log(
          "[Radar][Step 3] Triaged URLs:",
          triaged.map((t) => `${t.url} (${t.reason})`)
        );

        // STEP 4: FETCH (Listing pages + Internshala keyword URLs + Triaged URLs)
        send({
          type: "step",
          step: "reading",
          message: "Reading live opportunity pages...",
        });

        const internshalaSet = new Set(internshalaKeywordUrls);
        const allFetchUrls = Array.from(
          new Set([
            ...listingUrls,
            ...internshalaKeywordUrls,
            ...triaged.map((t) => t.url),
          ])
        );

        for (const u of allFetchUrls) {
          const matched = matchTrustedSource(u);
          send({
            type: "reading",
            url: u,
            label: matched ? matched.name : extractHostname(u) || u,
            status: "fetching",
          });
        }

        const { pages: fetchedPages, errors: fetchErrors } =
          await tinyfishFetchUrls(allFetchUrls);

        // Record status per source
        const sourceStatusMap = new Map<string, SourceStatus>();
        for (const src of TRUSTED_SOURCES) {
          const isActive = activeCategories.has(src.category);
          if (!isActive) {
            sourceStatusMap.set(src.name, {
              ...src,
              status: "unused",
              opportunitiesFound: 0,
            });
            continue;
          }

          const page = fetchedPages.get(src.url);
          if (!page || fetchErrors.has(src.url)) {
            sourceStatusMap.set(src.name, {
              ...src,
              status: "failed",
              chars: 0,
              opportunitiesFound: 0,
            });
          } else {
            const chars = page.text.length;
            sourceStatusMap.set(src.name, {
              ...src,
              status: chars >= 500 ? "ok" : "thin",
              chars,
              opportunitiesFound: 0,
            });
          }
        }

        // Emit reading status updates & log chars per page
        const pagesToExtract: Array<{
          url: string;
          text: string;
          sourceName: string;
        }> = [];

        for (const u of allFetchUrls) {
          const page = fetchedPages.get(u);
          const matched = matchTrustedSource(u);
          const label = matched ? matched.name : extractHostname(u) || u;

          if (!page || fetchErrors.has(u)) {
            console.log(
              `[Radar][Step 4] FAILED ${u}: ${fetchErrors.get(u) ?? "unknown error"}`
            );
            send({ type: "reading", url: u, label, status: "failed" });
            continue;
          }

          const chars = page.text.length;
          console.log(`[Radar][Step 4] Fetched ${u} -> ${chars} chars`);

          // Ignore Internshala keyword URLs if thin
          if (internshalaSet.has(u) && chars < 500) {
            send({ type: "reading", url: u, label, status: "thin" });
            continue;
          }

          const status = chars >= 500 ? "ok" : "thin";
          send({ type: "reading", url: u, label, status });

          if (chars >= 150) {
            pagesToExtract.push({
              url: u,
              text: page.text,
              sourceName: matched ? matched.name : extractHostname(u) || "Web",
            });
          }
        }

        // STEP 5: EXTRACT AND MATCH (Gemini, max 4 parallel)
        send({
          type: "step",
          step: "matching",
          message: `Extracting & matching opportunities from ${pagesToExtract.length} pages...`,
        });

        const extractLimiter = createLimiter(2);
        const extractedBatches = await Promise.all(
          pagesToExtract.map((p) =>
            extractLimiter(async () => {
              try {
                const items = await extractAndMatchOpportunities({
                  pageText: p.text,
                  pageUrl: p.url,
                  sourceName: p.sourceName,
                  today,
                  keywords: understanding.keywords,
                  profile,
                  lookingFor,
                });
                console.log(
                  `[Radar][Step 5] Extracted ${items.length} items from ${p.url}`
                );
                return items;
              } catch (err) {
                console.warn(
                  `[Radar][Step 5] Extraction failed for ${p.url}:`,
                  err
                );
                return [] as Opportunity[];
              }
            })
          )
        );

        const allExtracted = extractedBatches.flat();

        // STEP 6: VALIDATE AND RANK (in code)
        const { ranked, droppedExpired } = validateAndRankOpportunities(
          allExtracted,
          today
        );

        console.log(
          `[Radar][Step 6] Total extracted: ${allExtracted.length}, Dropped expired: ${droppedExpired}, Final returned: ${ranked.length}`
        );

        // Count opportunities found per source
        for (const opp of ranked) {
          const entry = sourceStatusMap.get(opp.source_name);
          if (entry) {
            entry.opportunitiesFound += 1;
          }
        }

        send({
          type: "step",
          step: "done",
          message: `Found ${ranked.length} matching opportunities.`,
        });

        send({
          type: "result",
          opportunities: ranked,
          sources: Array.from(sourceStatusMap.values()),
          meta: {
            totalExtracted: allExtracted.length,
            droppedExpired,
            totalReturned: ranked.length,
            today,
          },
        });
      } catch (err) {
        console.error("[Radar][Error]", err);
        const friendly = formatFriendlyError(err);
        send({
          type: "error",
          message: friendly.message,
          code: friendly.code,
        });
      } finally {
        controller.close();
      }
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
