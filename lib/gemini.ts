import { GoogleGenAI } from "@google/genai";
import {
  ALL_CATEGORIES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  Opportunity,
  OpportunityMode,
  OpportunityType,
  UnderstandingResult,
} from "@/lib/types";
import type { TinyFishSearchResult } from "@/lib/tinyfish";

const DEFAULT_GEMINI_MODEL = "gemini-3.5-flash-lite";
const FALLBACK_GEMINI_MODELS = [
  "gemini-3.1-flash-lite",
  "gemini-3.5-flash",
  "gemini-3.6-flash",
];

const DEFAULT_OPENROUTER_MODEL = "openrouter/free";

function getLlmProvider(): "openrouter" | "gemini" {
  if (process.env.OPENROUTER_API_KEY?.trim()) return "openrouter";
  if (process.env.GEMINI_API_KEY?.trim()) return "gemini";
  throw new Error("OPENROUTER_API_KEY or GEMINI_API_KEY is missing in environment");
}

function getGeminiClient(): { ai: GoogleGenAI; model: string } {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is missing in environment");
  }
  const model = process.env.GEMINI_MODEL?.trim() || DEFAULT_GEMINI_MODEL;
  return { ai: new GoogleGenAI({ apiKey }), model };
}

function isTransientLlmError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /429|502|503|504|UNAVAILABLE|DEADLINE_EXCEEDED|RESOURCE_EXHAUSTED|resource\s+has\s+been\s+exhausted|high demand|overloaded|rate limit/i.test(
    msg
  );
}

function isModelNotFoundError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /404|NOT_FOUND|no longer available|not found/i.test(msg);
}

async function generateWithOpenRouter(
  contents: string,
  temperature: number
): Promise<string | undefined> {
  const apiKey = process.env.OPENROUTER_API_KEY!.trim();
  const model = process.env.OPENROUTER_MODEL?.trim() || DEFAULT_OPENROUTER_MODEL;

  let lastErr: unknown;
  for (let attempt = 0; attempt < 3; attempt++) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 45_000);
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "http://localhost:3000",
          "X-Title": "Opportunity Radar",
        },
        body: JSON.stringify({
          model,
          temperature,
          messages: [
            {
              role: "system",
              content:
                "You are a precise JSON API. Always respond with valid JSON only, with no markdown fences or extra commentary.",
            },
            { role: "user", content: contents },
          ],
        }),
        signal: controller.signal,
      });

      if (!res.ok) {
        const body = await res.text().catch(() => "");
        const err = new Error(`OpenRouter HTTP ${res.status}: ${body.slice(0, 300)}`);
        if (res.status === 401 || res.status === 403) {
          throw err;
        }
        throw err;
      }

      const data = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      return data.choices?.[0]?.message?.content;
    } catch (err) {
      lastErr = err;
      if (!isTransientLlmError(err) || attempt === 2) {
        break;
      }
      const delayMs = 3000 * (attempt + 1);
      console.warn(
        `[OpenRouter] transient error (attempt ${attempt + 1}), retrying in ${delayMs}ms...`
      );
      await new Promise((r) => setTimeout(r, delayMs));
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastErr;
}

async function generateJsonWithRetry(
  contents: string,
  temperature: number
): Promise<string | undefined> {
  const provider = getLlmProvider();
  if (provider === "openrouter") {
    return generateWithOpenRouter(contents, temperature);
  }

  const { ai, model } = getGeminiClient();
  const modelsToTry = Array.from(new Set([model, ...FALLBACK_GEMINI_MODELS]));

  let lastErr: unknown;
  for (const currentModel of modelsToTry) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const response = await ai.models.generateContent({
          model: currentModel,
          contents,
          config: {
            responseMimeType: "application/json",
            temperature,
            httpOptions: { timeout: 45_000 },
          },
        });
        return response.text;
      } catch (err) {
        lastErr = err;
        if (isModelNotFoundError(err)) {
          console.warn(`[Gemini] ${currentModel} not available (404), trying fallback...`);
          break;
        }
        if (!isTransientLlmError(err)) {
          throw err;
        }
        const isRateLimit = /429|RESOURCE_EXHAUSTED|resource\s+has\s+been\s+exhausted/i.test(
          err instanceof Error ? err.message : String(err)
        );
        const delayMs = (isRateLimit ? 4000 : 1500) * (attempt + 1);
        console.warn(
          `[Gemini] ${currentModel} transient error (attempt ${attempt + 1}), retrying in ${delayMs}ms...`
        );
        await new Promise((r) => setTimeout(r, delayMs));
      }
    }
    console.warn(`[Gemini] Switching from ${currentModel} to next fallback model...`);
  }

  throw lastErr;
}

function parseJsonSafe<T>(raw: string | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    // Strip markdown fences if model included them
    const cleaned = raw
      .replace(/^```(?:json)?\s*/i, "")
      .replace(/\s*```$/i, "")
      .trim();
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      // Extract first JSON array or object from prose if needed
      const arrMatch = cleaned.match(/\[[\s\S]*\]/);
      if (arrMatch) {
        try {
          return JSON.parse(arrMatch[0]) as T;
        } catch {
          // ignore
        }
      }
      const objMatch = cleaned.match(/\{[\s\S]*\}/);
      if (objMatch) {
        try {
          return JSON.parse(objMatch[0]) as T;
        } catch {
          // ignore
        }
      }
      return fallback;
    }
  }
}

/**
 * STEP 1: Understand the student's request and profile.
 */
export async function understandStudentProfile(params: {
  lookingFor: string;
  profile: string;
  selectedCategories: OpportunityCategory[];
  today: string;
}): Promise<UnderstandingResult> {
  const categoryConstraint =
    params.selectedCategories.length > 0
      ? `The student explicitly selected these categories: ${params.selectedCategories.join(", ")}. Prefer these categories.`
      : `Choose the best matching categories from: ${ALL_CATEGORIES.join(", ")}.`;

  const prompt = `You are helping an Indian college student find currently open opportunities.
Today's date: ${params.today}

What the student is looking for:
${params.lookingFor}

Student profile:
${params.profile || "Indian college student (details not specified)"}

${categoryConstraint}

Return a single JSON object with this exact shape:
{
  "categories": ["...from: Internships, Hackathons, Competitions, Scholarships, Fellowships, Open Source..."],
  "keywords": ["5 to 8 specific keywords, e.g. machine learning, NLP, Python, stipend"],
  "skills": ["extracted technical or domain skills"],
  "level": "1st year | 2nd year | 3rd year | final year | graduate",
  "location_preference": "remote | <city> | any",
  "search_queries": ["5 short, specific search queries combining keywords with opportunity words like internship apply, hackathon registration open, scholarship 2026-27 last date, fellowship 2027 apply"]
}`;

  const rawText = await generateJsonWithRetry(prompt, 0.2);

  const parsed = parseJsonSafe<Partial<UnderstandingResult>>(rawText, {});

  const validCategories = (parsed.categories ?? []).filter((c): c is OpportunityCategory =>
    (ALL_CATEGORIES as string[]).includes(c)
  );

  return {
    categories:
      params.selectedCategories.length > 0
        ? params.selectedCategories
        : validCategories.length > 0
          ? validCategories
          : ALL_CATEGORIES,
    keywords: Array.isArray(parsed.keywords)
      ? parsed.keywords.slice(0, 8).map(String)
      : [],
    skills: Array.isArray(parsed.skills) ? parsed.skills.map(String) : [],
    level: parsed.level || "undergraduate",
    location_preference: parsed.location_preference || "any",
    search_queries: Array.isArray(parsed.search_queries)
      ? parsed.search_queries.slice(0, 5).map(String)
      : [params.lookingFor],
  };
}

export interface TriagedUrl {
  url: string;
  reason: string;
}

/**
 * STEP 3: Triage search results to pick the 8 most promising live opportunity/listing URLs.
 */
export async function triageSearchResults(params: {
  results: TinyFishSearchResult[];
  keywords: string[];
  today: string;
}): Promise<TriagedUrl[]> {
  if (params.results.length === 0) return [];

  const compactResults = params.results.map((r, idx) => ({
    index: idx,
    title: r.title,
    snippet: r.snippet?.slice(0, 260) ?? "",
    url: r.url,
    date: r.date ?? null,
  }));

  const prompt = `Today's date is ${params.today}.
User keywords: ${params.keywords.join(", ")}

Review these search results and pick up to 8 most promising URLs that look like a SPECIFIC opportunity page or a LIVE listing page.
Reject listicles ("top 10", "best", "how to", "tips"), news recaps, winners/results pages, and anything clearly past its date.

Search results:
${JSON.stringify(compactResults, null, 2)}

Return a JSON array of up to 8 objects:
[{ "url": "https://...", "reason": "short 1-line reason why this is promising" }]`;

  const rawText = await generateJsonWithRetry(prompt, 0.1);

  const parsed = parseJsonSafe<unknown>(rawText, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter(
      (item): item is TriagedUrl =>
        Boolean(item) &&
        typeof (item as TriagedUrl).url === "string" &&
        (item as TriagedUrl).url.startsWith("http")
    )
    .slice(0, 8)
    .map((item) => ({
      url: item.url,
      reason: String(item.reason || "Promising opportunity page"),
    }));
}

const VALID_TYPES = new Set<OpportunityType>([
  "Internship",
  "Hackathon",
  "Competition",
  "Scholarship",
  "Fellowship",
  "Open Source",
]);

const VALID_MODES = new Set<OpportunityMode>([
  "Online",
  "In-person",
  "Hybrid",
  "Remote",
  "Unknown",
]);

/**
 * STEP 5: Extract and match currently open opportunities from a fetched page.
 */
export async function extractAndMatchOpportunities(params: {
  pageText: string;
  pageUrl: string;
  sourceName: string;
  today: string;
  keywords: string[];
  profile: string;
  lookingFor: string;
}): Promise<Opportunity[]> {
  const truncatedText = params.pageText.slice(0, 12_000);

  const prompt = `Today's date: ${params.today}
Page URL: ${params.pageUrl}
Source Name: ${params.sourceName}
Student is looking for: ${params.lookingFor}
Student profile: ${params.profile || "Indian college student"}
Target keywords: ${params.keywords.join(", ")}

Extract ONLY real, specific opportunities that are currently open or upcoming as of today (${params.today}).
Ignore ads, navigation, and expired items. If the page only shows past dates or the program is between cycles, return an empty array [].
NEVER invent or guess deadlines.

Return a JSON array, max 10 items:
[{
  "title": "string",
  "organization": "string",
  "type": "Internship | Hackathon | Competition | Scholarship | Fellowship | Open Source",
  "mode": "Online | In-person | Hybrid | Remote | Unknown",
  "location": "string",
  "deadline_text": "string or null",
  "deadline_iso": "YYYY-MM-DD or null",
  "eligibility": "one line string",
  "stipend_or_prize": "string or null",
  "link": "the specific opportunity URL if present in the page, otherwise ${params.pageUrl}",
  "evidence": "short quote from the page showing the deadline or open status",
  "keyword_matches": ["which user keywords it matches"],
  "fit_score": 1-10 integer based on keywords, skills, level, location,
  "why_it_fits": "one sentence written directly to the student"
}]

PAGE TEXT:
${truncatedText}`;

  const rawText = await generateJsonWithRetry(prompt, 0.1);

  const parsed = parseJsonSafe<unknown>(rawText, []);
  if (!Array.isArray(parsed)) return [];

  return parsed
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === "object"))
    .slice(0, 10)
    .map((item) => {
      const rawType = String(item.type || "Internship");
      const type: OpportunityType = VALID_TYPES.has(rawType as OpportunityType)
        ? (rawType as OpportunityType)
        : "Internship";

      const rawMode = String(item.mode || "Unknown");
      const mode: OpportunityMode = VALID_MODES.has(rawMode as OpportunityMode)
        ? (rawMode as OpportunityMode)
        : "Unknown";

      const rawScore = Number(item.fit_score);
      const fit_score = Number.isFinite(rawScore)
        ? Math.max(1, Math.min(10, Math.round(rawScore)))
        : 5;

      const rawDeadlineIso =
        typeof item.deadline_iso === "string" &&
        /^\d{4}-\d{2}-\d{2}$/.test(item.deadline_iso.trim())
          ? item.deadline_iso.trim()
          : null;

      const rawLink =
        typeof item.link === "string" && item.link.startsWith("http")
          ? item.link.trim()
          : params.pageUrl;

      return {
        title: String(item.title || "Untitled Opportunity").trim(),
        organization: String(item.organization || params.sourceName).trim(),
        type,
        mode,
        location: String(item.location || "India / Remote").trim(),
        deadline_text:
          item.deadline_text && typeof item.deadline_text === "string"
            ? item.deadline_text.trim()
            : null,
        deadline_iso: rawDeadlineIso,
        eligibility: String(item.eligibility || "See opportunity page").trim(),
        stipend_or_prize:
          item.stipend_or_prize && typeof item.stipend_or_prize === "string"
            ? item.stipend_or_prize.trim()
            : null,
        link: rawLink,
        evidence: String(item.evidence || "").trim(),
        keyword_matches: Array.isArray(item.keyword_matches)
          ? item.keyword_matches.map(String)
          : [],
        fit_score,
        why_it_fits: String(item.why_it_fits || "Matches your search criteria.").trim(),
        source_name: params.sourceName,
      };
    });
}
