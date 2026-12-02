import { TRUSTED_SOURCES, type TrustedSource } from "@/config/sources";
import type { Opportunity } from "@/lib/types";

export function formatDateISO(date: Date): string {
  return date.toISOString().slice(0, 10);
}

export function daysAgoISO(days: number, from = new Date()): string {
  const d = new Date(from);
  d.setUTCDate(d.getUTCDate() - days);
  return formatDateISO(d);
}

export function slugifyKeyword(keyword: string): string {
  return keyword
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function extractHostname(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "").toLowerCase();
  } catch {
    return "";
  }
}

export function matchTrustedSource(
  url: string,
  sources: TrustedSource[] = TRUSTED_SOURCES
): TrustedSource | undefined {
  const host = extractHostname(url);
  if (!host) return undefined;
  return sources.find(
    (s) =>
      host === s.domain.toLowerCase() ||
      host.endsWith("." + s.domain.toLowerCase())
  );
}

function infoScore(opp: Opportunity): number {
  let score = 0;
  if (opp.deadline_iso) score += 3;
  if (opp.deadline_text) score += 2;
  if (opp.stipend_or_prize) score += 2;
  if (opp.evidence) score += 2;
  if (opp.eligibility && opp.eligibility !== "See opportunity page") score += 1;
  score += opp.keyword_matches.length;
  return score;
}

function normalizeKey(opp: Opportunity): string {
  const norm = (s: string) =>
    s
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, " ")
      .trim();
  return `${norm(opp.title)}::${norm(opp.organization)}`;
}

/**
 * STEP 6: Validate, drop expired items, dedupe, and rank (pure code, no AI).
 */
export function validateAndRankOpportunities(
  items: Opportunity[],
  today: string
): {
  ranked: Opportunity[];
  droppedExpired: number;
} {
  let droppedExpired = 0;
  const active: Opportunity[] = [];

  for (const item of items) {
    if (item.deadline_iso && item.deadline_iso < today) {
      droppedExpired++;
      continue;
    }
    active.push(item);
  }

  // Dedupe by normalized title + organization, keeping the richer entry
  const dedupedMap = new Map<string, Opportunity>();
  for (const item of active) {
    const key = normalizeKey(item);
    const existing = dedupedMap.get(key);
    if (!existing || infoScore(item) > infoScore(existing)) {
      dedupedMap.set(key, item);
    }
  }

  const ranked = Array.from(dedupedMap.values()).sort((a, b) => {
    if (b.fit_score !== a.fit_score) {
      return b.fit_score - a.fit_score;
    }
    if (a.deadline_iso && b.deadline_iso) {
      return a.deadline_iso.localeCompare(b.deadline_iso);
    }
    if (a.deadline_iso) return -1;
    if (b.deadline_iso) return 1;
    return 0;
  });

  return {
    ranked: ranked.slice(0, 30),
    droppedExpired,
  };
}
