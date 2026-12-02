import { createLimiter } from "@/lib/concurrency";

const SEARCH_ENDPOINT = "https://api.search.tinyfish.ai";
const FETCH_ENDPOINT = "https://api.fetch.tinyfish.ai";

const SEARCH_TIMEOUT_MS = 15_000;
const FETCH_TIMEOUT_MS = 150_000;
const CACHE_TTL_MS = 30 * 60 * 1000; // 30 minutes
const RETRY_429_DELAY_MS = 3_000;

// Rate limit: 30 req/min -> cap at max 4 parallel TinyFish calls
const tinyfishLimiter = createLimiter(4);

let loggedFirstSearchResponse = false;

export class TinyFishError extends Error {
  status?: number;
  friendlyMessage: string;

  constructor(message: string, friendlyMessage: string, status?: number) {
    super(message);
    this.name = "TinyFishError";
    this.status = status;
    this.friendlyMessage = friendlyMessage;
  }
}

export function mapTinyFishStatusToFriendly(status?: number): string {
  if (status === 401 || status === 403) return "Your API key looks wrong";
  if (status === 429) return "Too many requests, wait a minute";
  if (status === 402) return "Daily free limit reached";
  return "Couldn't reach TinyFish";
}

function getApiKey(): string {
  const key = process.env.TINYFISH_API_KEY?.trim();
  if (!key) {
    throw new TinyFishError(
      "TINYFISH_API_KEY is missing in environment",
      "Your API key looks wrong",
      401
    );
  }
  return key;
}

export interface TinyFishSearchResult {
  position?: number;
  title: string;
  snippet: string;
  url: string;
  site_name?: string;
  date?: string;
}

export interface TinyFishSearchParams {
  query: string;
  location?: string;
  language?: string;
  after_date?: string;
  include_domains?: string[];
  exclude_domains?: string[];
}

export interface TinyFishFetchedPage {
  url: string;
  final_url?: string;
  title?: string;
  text: string;
}

export interface TinyFishFetchError {
  url: string;
  error: string;
}

interface CacheEntry {
  page: TinyFishFetchedPage | null;
  error?: string;
  expiresAt: number;
}

// Persist in-memory cache across Next.js dev hot reloads
const globalForCache = globalThis as unknown as {
  __tinyfishFetchCache?: Map<string, CacheEntry>;
};
const fetchCache =
  globalForCache.__tinyfishFetchCache ?? new Map<string, CacheEntry>();
globalForCache.__tinyfishFetchCache = fetchCache;

async function fetchWithRetry(
  url: string,
  init: RequestInit,
  timeoutMs: number
): Promise<Response> {
  const attempt = async (): Promise<Response> => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(url, { ...init, signal: controller.signal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new TinyFishError(
        `Network error calling TinyFish: ${msg}`,
        "Couldn't reach TinyFish"
      );
    } finally {
      clearTimeout(timer);
    }
  };

  let res = await attempt();
  if (res.status === 429) {
    console.warn("[TinyFish] Hit 429 rate limit; retrying once after 3s...");
    await new Promise((r) => setTimeout(r, RETRY_429_DELAY_MS));
    res = await attempt();
  }

  if (!res.ok) {
    const bodyText = await res.text().catch(() => "");
    throw new TinyFishError(
      `TinyFish HTTP ${res.status}: ${bodyText.slice(0, 300)}`,
      mapTinyFishStatusToFriendly(res.status),
      res.status
    );
  }

  return res;
}

/**
 * Call TinyFish Search API with concurrency limiting and 429 retry.
 */
export async function tinyfishSearch(
  params: TinyFishSearchParams
): Promise<TinyFishSearchResult[]> {
  const apiKey = getApiKey();

  const searchUrl = new URL(SEARCH_ENDPOINT);
  searchUrl.searchParams.set("query", params.query);
  searchUrl.searchParams.set("location", params.location ?? "IN");
  searchUrl.searchParams.set("language", params.language ?? "en");
  if (params.after_date) {
    searchUrl.searchParams.set("after_date", params.after_date);
  }
  if (params.include_domains && params.include_domains.length > 0) {
    searchUrl.searchParams.set(
      "include_domains",
      params.include_domains.join(",")
    );
  }
  if (params.exclude_domains && params.exclude_domains.length > 0) {
    searchUrl.searchParams.set(
      "exclude_domains",
      params.exclude_domains.join(",")
    );
  }

  return tinyfishLimiter(async () => {
    const res = await fetchWithRetry(
      searchUrl.toString(),
      {
        method: "GET",
        headers: {
          "X-API-Key": apiKey,
        },
      },
      SEARCH_TIMEOUT_MS
    );

    const data = await res.json();

    if (!loggedFirstSearchResponse) {
      loggedFirstSearchResponse = true;
      console.log(
        "[TinyFish Search] Raw first response:",
        JSON.stringify(data, null, 2).slice(0, 2000)
      );
    }

    const results: TinyFishSearchResult[] = Array.isArray(data?.results)
      ? data.results
      : [];
    return results;
  });
}

/**
 * Fetch up to 10 URLs at a time via TinyFish Fetch API, using a 30-min in-memory cache.
 */
export async function tinyfishFetchUrls(
  urls: string[],
  options?: { skipCache?: boolean }
): Promise<{
  pages: Map<string, TinyFishFetchedPage>;
  errors: Map<string, string>;
}> {
  const apiKey = getApiKey();
  const pages = new Map<string, TinyFishFetchedPage>();
  const errors = new Map<string, string>();
  const now = Date.now();

  const toFetch: string[] = [];
  for (const url of urls) {
    if (!options?.skipCache) {
      const cached = fetchCache.get(url);
      if (cached && cached.expiresAt > now) {
        if (cached.page) {
          pages.set(url, cached.page);
        } else if (cached.error) {
          errors.set(url, cached.error);
        }
        continue;
      }
    }
    toFetch.push(url);
  }

  // Batch into chunks of max 10 URLs per call
  const batches: string[][] = [];
  for (let i = 0; i < toFetch.length; i += 10) {
    batches.push(toFetch.slice(i, i + 10));
  }

  await Promise.all(
    batches.map((batch) =>
      tinyfishLimiter(async () => {
        const res = await fetchWithRetry(
          FETCH_ENDPOINT,
          {
            method: "POST",
            headers: {
              "X-API-Key": apiKey,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({ urls: batch }),
          },
          FETCH_TIMEOUT_MS
        );

        const data = (await res.json()) as {
          results?: TinyFishFetchedPage[];
          errors?: TinyFishFetchError[];
        };

        const returnedUrls = new Set<string>();

        for (const item of data.results ?? []) {
          const text = typeof item.text === "string" ? item.text : "";
          const page: TinyFishFetchedPage = {
            url: item.url,
            final_url: item.final_url,
            title: item.title,
            text,
          };
          pages.set(item.url, page);
          returnedUrls.add(item.url);
          fetchCache.set(item.url, {
            page,
            expiresAt: Date.now() + CACHE_TTL_MS,
          });
        }

        for (const errItem of data.errors ?? []) {
          const errMsg = errItem.error || "Fetch failed";
          errors.set(errItem.url, errMsg);
          returnedUrls.add(errItem.url);
          fetchCache.set(errItem.url, {
            page: null,
            error: errMsg,
            expiresAt: Date.now() + CACHE_TTL_MS,
          });
        }

        // Handle any URL silently omitted by API
        for (const u of batch) {
          if (!returnedUrls.has(u)) {
            errors.set(u, "No result returned");
          }
        }
      })
    )
  );

  return { pages, errors };
}
