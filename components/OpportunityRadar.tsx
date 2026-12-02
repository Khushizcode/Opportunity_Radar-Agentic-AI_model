"use client";

import React, { useEffect, useMemo, useState } from "react";
import {
  AlertCircle,
  ArrowUpRight,
  Award,
  Calendar,
  Check,
  ChevronDown,
  ChevronUp,
  Clock,
  Loader2,
  MapPin,
  Moon,
  Radar,
  Sparkles,
  Sun,
} from "lucide-react";
import {
  ALL_CATEGORIES,
  TRUSTED_SOURCES,
  type OpportunityCategory,
} from "@/config/sources";
import type {
  Opportunity,
  OpportunityType,
  PipelineStepId,
  RadarSSEEvent,
  SourceStatus,
  UnderstandingResult,
} from "@/lib/types";

const EXAMPLES = [
  {
    label: "Paid AI/ML internship, 3rd year B.Tech",
    lookingFor: "Paid AI/ML or data science internship, remote or Bengaluru",
    profile:
      "3rd year B.Tech CSE student in India. Skills: Python, PyTorch, scikit-learn, SQL, FastAPI. Looking for summer/part-time internships with stipend.",
    categories: ["Internships"] as OpportunityCategory[],
  },
  {
    label: "Hackathons for beginners in web dev",
    lookingFor: "Beginner-friendly web development or AI hackathons open now",
    profile:
      "2nd year B.Tech IT student. Skills: React, Next.js, TypeScript, Tailwind CSS, Node.js. Interested in building full-stack products and winning prizes.",
    categories: ["Hackathons"] as OpportunityCategory[],
  },
  {
    label: "Scholarships for engineering students",
    lookingFor: "Scholarships or fellowships for Indian engineering undergraduates",
    profile:
      "2nd year B.E. Computer Engineering student in Pune, 8.9 CGPA. Looking for merit or need-cum-merit scholarships and research fellowships.",
    categories: ["Scholarships", "Fellowships"] as OpportunityCategory[],
  },
];

const PIPELINE_STEPS: Array<{ id: PipelineStepId; label: string }> = [
  { id: "understanding", label: "Understanding you" },
  { id: "searching", label: "Searching trusted sites" },
  { id: "reading", label: "Reading pages" },
  { id: "matching", label: "Matching" },
  { id: "done", label: "Done" },
];

const TYPE_BADGE_STYLES: Record<OpportunityType, string> = {
  Internship:
    "bg-indigo-50 text-indigo-700 border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800",
  Hackathon:
    "bg-violet-50 text-violet-700 border-violet-200 dark:bg-violet-950/60 dark:text-violet-300 dark:border-violet-800",
  Competition:
    "bg-amber-50 text-amber-800 border-amber-200 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800",
  Scholarship:
    "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800",
  Fellowship:
    "bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-950/60 dark:text-sky-300 dark:border-sky-800",
  "Open Source":
    "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800",
};

interface ReadingPill {
  url: string;
  label: string;
  status: "fetching" | "ok" | "thin" | "failed";
}

function daysUntil(deadlineIso: string | null): number | null {
  if (!deadlineIso) return null;
  const target = new Date(`${deadlineIso}T23:59:59Z`);
  if (Number.isNaN(target.getTime())) return null;
  const now = new Date();
  const diffMs = target.getTime() - now.getTime();
  return Math.ceil(diffMs / (1000 * 60 * 60 * 24));
}

function fitCircleClasses(score: number): string {
  if (score >= 8) {
    return "bg-emerald-50 text-emerald-700 ring-emerald-500/30 dark:bg-emerald-950/70 dark:text-emerald-300 dark:ring-emerald-500/40";
  }
  if (score >= 5) {
    return "bg-amber-50 text-amber-700 ring-amber-500/30 dark:bg-amber-950/70 dark:text-amber-300 dark:ring-amber-500/40";
  }
  return "bg-slate-100 text-slate-600 ring-slate-400/30 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-600/40";
}

export default function OpportunityRadar() {
  const [dark, setDark] = useState(false);
  const [lookingFor, setLookingFor] = useState("");
  const [profile, setProfile] = useState("");
  const [selectedCategories, setSelectedCategories] = useState<
    OpportunityCategory[]
  >([]);

  const [loading, setLoading] = useState(false);
  const [currentStep, setCurrentStep] = useState<PipelineStepId | null>(null);
  const [stepMessage, setStepMessage] = useState("");
  const [understanding, setUnderstanding] =
    useState<UnderstandingResult | null>(null);
  const [readingPills, setReadingPills] = useState<ReadingPill[]>([]);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const [opportunities, setOpportunities] = useState<Opportunity[] | null>(
    null
  );
  const [sources, setSources] = useState<SourceStatus[]>(() =>
    TRUSTED_SOURCES.map((s) => ({
      ...s,
      status: "unused",
      opportunitiesFound: 0,
    }))
  );
  const [sourcesOpen, setSourcesOpen] = useState(false);

  // Result filters
  const [typeFilter, setTypeFilter] = useState<OpportunityType | "All">("All");
  const [closingSoonOnly, setClosingSoonOnly] = useState(false);
  const [sortBy, setSortBy] = useState<"fit" | "deadline">("fit");

  useEffect(() => {
    const prefersDark = window.matchMedia(
      "(prefers-color-scheme: dark)"
    ).matches;
    setDark(prefersDark);
  }, []);

  useEffect(() => {
    document.documentElement.classList.toggle("dark", dark);
  }, [dark]);

  const toggleCategory = (cat: OpportunityCategory) => {
    setSelectedCategories((prev) =>
      prev.includes(cat) ? prev.filter((c) => c !== cat) : [...prev, cat]
    );
  };

  const applyExample = (ex: (typeof EXAMPLES)[number]) => {
    setLookingFor(ex.lookingFor);
    setProfile(ex.profile);
    setSelectedCategories(ex.categories);
  };

  const handleSearch = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!lookingFor.trim() || loading) return;

    setLoading(true);
    setErrorMsg(null);
    setCurrentStep("understanding");
    setStepMessage("Understanding your profile & goals...");
    setUnderstanding(null);
    setReadingPills([]);
    setOpportunities(null);
    setTypeFilter("All");
    setClosingSoonOnly(false);

    try {
      const res = await fetch("/api/radar", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          lookingFor,
          profile,
          categories: selectedCategories,
        }),
      });

      if (!res.ok || !res.body) {
        const errData = await res.json().catch(() => null);
        setErrorMsg(
          errData?.error || "Couldn't reach Opportunity Radar server."
        );
        setLoading(false);
        return;
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = "";

      while (true) {
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        const chunks = buffer.split("\n\n");
        buffer = chunks.pop() || "";

        for (const chunk of chunks) {
          const line = chunk
            .split("\n")
            .find((l) => l.startsWith("data: "));
          if (!line) continue;
          const jsonStr = line.slice(6).trim();
          if (!jsonStr) continue;

          const event = JSON.parse(jsonStr) as RadarSSEEvent;
          if (event.type === "step") {
            setCurrentStep(event.step);
            setStepMessage(event.message);
          } else if (event.type === "understanding") {
            setUnderstanding(event.data);
          } else if (event.type === "reading") {
            setReadingPills((prev) => {
              const idx = prev.findIndex((p) => p.url === event.url);
              const nextPill: ReadingPill = {
                url: event.url,
                label: event.label,
                status: event.status,
              };
              if (idx === -1) return [...prev, nextPill];
              const copy = [...prev];
              copy[idx] = nextPill;
              return copy;
            });
          } else if (event.type === "result") {
            setOpportunities(event.opportunities);
            setSources(event.sources);
            setCurrentStep("done");
          } else if (event.type === "error") {
            setErrorMsg(event.message);
          }
        }
      }
    } catch {
      setErrorMsg("Couldn't reach TinyFish");
    } finally {
      setLoading(false);
    }
  };

  const filteredOpportunities = useMemo(() => {
    if (!opportunities) return [];
    let list = [...opportunities];

    if (typeFilter !== "All") {
      list = list.filter((o) => o.type === typeFilter);
    }

    if (closingSoonOnly) {
      list = list.filter((o) => {
        const d = daysUntil(o.deadline_iso);
        return d !== null && d >= 0 && d <= 14;
      });
    }

    list.sort((a, b) => {
      if (sortBy === "deadline") {
        if (a.deadline_iso && b.deadline_iso) {
          return a.deadline_iso.localeCompare(b.deadline_iso);
        }
        if (a.deadline_iso) return -1;
        if (b.deadline_iso) return 1;
        return b.fit_score - a.fit_score;
      }
      if (b.fit_score !== a.fit_score) return b.fit_score - a.fit_score;
      if (a.deadline_iso && b.deadline_iso) {
        return a.deadline_iso.localeCompare(b.deadline_iso);
      }
      return a.deadline_iso ? -1 : b.deadline_iso ? 1 : 0;
    });

    return list;
  }, [opportunities, typeFilter, closingSoonOnly, sortBy]);

  const currentStepIndex = currentStep
    ? PIPELINE_STEPS.findIndex((s) => s.id === currentStep)
    : -1;

  return (
    <div className="min-h-screen flex flex-col">
      {/* Top Bar */}
      <header className="border-b border-slate-200/80 dark:border-slate-800/80 bg-white/80 dark:bg-slate-900/80 backdrop-blur-md sticky top-0 z-20">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-14 flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-indigo-600 text-white flex items-center justify-center shadow-sm">
              <Radar className="w-4 h-4" />
            </div>
            <span className="font-semibold tracking-tight text-slate-900 dark:text-white">
              Opportunity Radar
            </span>
          </div>

          <button
            type="button"
            onClick={() => setDark((d) => !d)}
            aria-label="Toggle dark mode"
            className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
          >
            {dark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 sm:py-12 space-y-8">
        {/* Hero & Search Form */}
        <section className="max-w-3xl mx-auto text-center space-y-3">
          <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-xs font-medium bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800">
            <Sparkles className="w-3.5 h-3.5" />
            Live Web Search & Extraction
          </div>
          <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white">
            Opportunity Radar
          </h1>
          <p className="text-slate-600 dark:text-slate-400 text-base sm:text-lg">
            Live opportunities from 20 trusted sources, matched to you
          </p>
        </section>

        <section className="max-w-3xl mx-auto">
          <form
            onSubmit={handleSearch}
            className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 sm:p-6 space-y-5"
          >
            {/* Example Quick-Fill Buttons */}
            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                Try an example:
              </span>
              {EXAMPLES.map((ex) => (
                <button
                  key={ex.label}
                  type="button"
                  onClick={() => applyExample(ex)}
                  className="text-xs px-2.5 py-1 rounded-full border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 text-slate-700 dark:text-slate-300 hover:border-indigo-400 hover:text-indigo-600 dark:hover:text-indigo-400 transition-colors"
                >
                  {ex.label}
                </button>
              ))}
            </div>

            <div className="space-y-4">
              <div>
                <label
                  htmlFor="lookingFor"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  What are you looking for?
                </label>
                <input
                  id="lookingFor"
                  type="text"
                  required
                  value={lookingFor}
                  onChange={(e) => setLookingFor(e.target.value)}
                  placeholder="e.g., paid ML internship, remote, or AI hackathons"
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500"
                />
              </div>

              <div>
                <label
                  htmlFor="profile"
                  className="block text-sm font-medium text-slate-700 dark:text-slate-200 mb-1.5"
                >
                  About you{" "}
                  <span className="font-normal text-slate-400">
                    (course, year, college/city, skills, interests)
                  </span>
                </label>
                <textarea
                  id="profile"
                  rows={3}
                  value={profile}
                  onChange={(e) => setProfile(e.target.value)}
                  placeholder="e.g., 3rd year B.Tech CSE in Bengaluru. Skills: Python, PyTorch, React, SQL. Interested in AI/ML internships and open-source."
                  className="w-full rounded-xl border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 px-3.5 py-2.5 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-indigo-500/40 focus:border-indigo-500 resize-none"
                />
              </div>

              {/* Category Chips */}
              <div className="space-y-1.5">
                <span className="block text-xs font-medium text-slate-500 dark:text-slate-400">
                  Categories
                </span>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    onClick={() => setSelectedCategories([])}
                    className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                      selectedCategories.length === 0
                        ? "bg-indigo-600 text-white border-indigo-600"
                        : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400"
                    }`}
                  >
                    All
                  </button>
                  {ALL_CATEGORIES.map((cat) => {
                    const active = selectedCategories.includes(cat);
                    return (
                      <button
                        key={cat}
                        type="button"
                        onClick={() => toggleCategory(cat)}
                        className={`px-3 py-1.5 rounded-full text-xs font-medium border transition-colors ${
                          active
                            ? "bg-indigo-600 text-white border-indigo-600"
                            : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-indigo-400"
                        }`}
                      >
                        {cat}
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <button
              type="submit"
              disabled={loading || !lookingFor.trim()}
              className="w-full py-3 px-5 rounded-xl bg-indigo-600 hover:bg-indigo-700 disabled:opacity-60 disabled:cursor-not-allowed text-white font-semibold text-sm shadow-sm flex items-center justify-center gap-2 transition-colors"
            >
              {loading ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Scanning live opportunities...
                </>
              ) : (
                <>
                  <Radar className="w-4 h-4" />
                  Find opportunities
                </>
              )}
            </button>
          </form>
        </section>

        {/* Friendly Error Banner */}
        {errorMsg && (
          <section className="max-w-3xl mx-auto">
            <div className="rounded-xl border border-rose-200 dark:border-rose-900 bg-rose-50 dark:bg-rose-950/50 p-4 flex items-center gap-3 text-rose-800 dark:text-rose-200 text-sm">
              <AlertCircle className="w-5 h-5 shrink-0" />
              <span>{errorMsg}</span>
            </div>
          </section>
        )}

        {/* Live Progress Tracker */}
        {(loading || currentStep !== null) && (
          <section className="max-w-3xl mx-auto bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              {PIPELINE_STEPS.map((step, idx) => {
                const isDone =
                  currentStep === "done" || idx < currentStepIndex;
                const isCurrent =
                  loading && idx === currentStepIndex && currentStep !== "done";
                return (
                  <div
                    key={step.id}
                    className="flex items-center gap-2 text-xs font-medium"
                  >
                    <span
                      className={`w-5 h-5 rounded-full flex items-center justify-center ${
                        isDone
                          ? "bg-emerald-500 text-white"
                          : isCurrent
                            ? "bg-indigo-600 text-white"
                            : "bg-slate-200 dark:bg-slate-800 text-slate-500"
                      }`}
                    >
                      {isDone ? (
                        <Check className="w-3 h-3" />
                      ) : isCurrent ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        idx + 1
                      )}
                    </span>
                    <span
                      className={
                        isDone || isCurrent
                          ? "text-slate-900 dark:text-white"
                          : "text-slate-400 dark:text-slate-500"
                      }
                    >
                      {step.label}
                    </span>
                  </div>
                );
              })}
            </div>

            {stepMessage && (
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {stepMessage}
              </p>
            )}

            {/* Extracted Keyword Chips */}
            {understanding && understanding.keywords.length > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  AI understood:
                </span>
                <div className="flex flex-wrap gap-1.5">
                  {understanding.keywords.map((kw) => (
                    <span
                      key={kw}
                      className="px-2.5 py-0.5 rounded-full text-xs bg-indigo-50 text-indigo-700 border border-indigo-200 dark:bg-indigo-950/60 dark:text-indigo-300 dark:border-indigo-800"
                    >
                      {kw}
                    </span>
                  ))}
                </div>
              </div>
            )}

            {/* Pages Being Read Pills */}
            {readingPills.length > 0 && (
              <div className="pt-2 border-t border-slate-100 dark:border-slate-800 space-y-1.5">
                <span className="text-xs font-medium text-slate-500 dark:text-slate-400">
                  Pages read ({readingPills.length}):
                </span>
                <div className="flex flex-wrap gap-1.5 max-h-28 overflow-y-auto">
                  {readingPills.map((pill) => {
                    const dotColor =
                      pill.status === "ok"
                        ? "bg-emerald-500"
                        : pill.status === "thin"
                          ? "bg-amber-500"
                          : pill.status === "failed"
                            ? "bg-rose-500"
                            : "bg-indigo-500 animate-pulse";
                    return (
                      <span
                        key={pill.url}
                        title={pill.url}
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300"
                      >
                        <span
                          className={`w-1.5 h-1.5 rounded-full ${dotColor}`}
                        />
                        {pill.label}
                      </span>
                    );
                  })}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Results Section */}
        {opportunities !== null && (
          <section className="space-y-5">
            {/* Filters Bar */}
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-4 shadow-sm">
              <div className="flex flex-wrap items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => setTypeFilter("All")}
                  className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                    typeFilter === "All"
                      ? "bg-indigo-600 text-white border-indigo-600"
                      : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                  }`}
                >
                  All ({opportunities.length})
                </button>
                {(
                  [
                    "Internship",
                    "Hackathon",
                    "Competition",
                    "Scholarship",
                    "Fellowship",
                    "Open Source",
                  ] as OpportunityType[]
                ).map((t) => {
                  const count = opportunities.filter((o) => o.type === t).length;
                  if (count === 0) return null;
                  return (
                    <button
                      key={t}
                      type="button"
                      onClick={() => setTypeFilter(t)}
                      className={`px-3 py-1 rounded-full text-xs font-medium border transition-colors ${
                        typeFilter === t
                          ? "bg-indigo-600 text-white border-indigo-600"
                          : "bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-700"
                      }`}
                    >
                      {t} ({count})
                    </button>
                  );
                })}
              </div>

              <div className="flex items-center gap-3">
                <label className="inline-flex items-center gap-2 text-xs font-medium text-slate-700 dark:text-slate-300 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={closingSoonOnly}
                    onChange={(e) => setClosingSoonOnly(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                  />
                  Closing soon
                </label>

                <select
                  value={sortBy}
                  onChange={(e) =>
                    setSortBy(e.target.value as "fit" | "deadline")
                  }
                  aria-label="Sort results"
                  className="text-xs rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 px-2.5 py-1.5 text-slate-700 dark:text-slate-200 focus:outline-none"
                >
                  <option value="fit">Sort: Best match</option>
                  <option value="deadline">Sort: Deadline</option>
                </select>
              </div>
            </div>

            {/* Cards Grid or Friendly Empty State */}
            {filteredOpportunities.length === 0 ? (
              <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 p-10 text-center space-y-2 shadow-sm">
                <p className="text-base font-medium text-slate-900 dark:text-white">
                  No currently open opportunities matched these filters.
                </p>
                <p className="text-sm text-slate-500 dark:text-slate-400">
                  Try broadening your keywords, selecting more categories, or
                  turning off &ldquo;Closing soon&rdquo;.
                </p>
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-5">
                {filteredOpportunities.map((opp, index) => {
                  const days = daysUntil(opp.deadline_iso);
                  const isUrgent = days !== null && days >= 0 && days <= 7;

                  return (
                    <article
                      key={`${opp.link}-${index}`}
                      className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm hover:shadow-md transition-shadow p-5 flex flex-col justify-between gap-4"
                    >
                      <div className="space-y-3">
                        {/* Header: Type Badge + Fit Score Circle */}
                        <div className="flex items-start justify-between gap-3">
                          <span
                            className={`inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-medium border ${TYPE_BADGE_STYLES[opp.type]}`}
                          >
                            {opp.type}
                          </span>
                          <div
                            title={`Fit score: ${opp.fit_score}/10`}
                            className={`w-9 h-9 rounded-full ring-2 flex items-center justify-center text-xs font-bold shrink-0 ${fitCircleClasses(
                              opp.fit_score
                            )}`}
                          >
                            {opp.fit_score}
                          </div>
                        </div>

                        {/* Title & Org */}
                        <div>
                          <h3 className="font-semibold text-slate-900 dark:text-white leading-snug line-clamp-2">
                            {opp.title}
                          </h3>
                          <p className="text-xs font-medium text-slate-500 dark:text-slate-400 mt-0.5">
                            {opp.organization}
                          </p>
                        </div>

                        {/* Meta: Mode + Location, Deadline, Stipend */}
                        <div className="space-y-1.5 text-xs">
                          <div className="flex items-center gap-1.5 text-slate-600 dark:text-slate-300">
                            <MapPin className="w-3.5 h-3.5 shrink-0 text-slate-400" />
                            <span>
                              {opp.mode} · {opp.location}
                            </span>
                          </div>

                          <div
                            className={`flex items-center gap-1.5 ${
                              !opp.deadline_iso
                                ? "text-slate-400 dark:text-slate-500"
                                : isUrgent
                                  ? "text-rose-600 dark:text-rose-400 font-medium"
                                  : "text-slate-600 dark:text-slate-300"
                            }`}
                          >
                            {isUrgent ? (
                              <Clock className="w-3.5 h-3.5 shrink-0" />
                            ) : (
                              <Calendar className="w-3.5 h-3.5 shrink-0" />
                            )}
                            <span>
                              {opp.deadline_iso
                                ? `${opp.deadline_text || opp.deadline_iso}${
                                    days !== null ? ` (${days}d left)` : ""
                                  }`
                                : "Deadline not listed - check link"}
                            </span>
                          </div>

                          {opp.stipend_or_prize && (
                            <div className="flex items-center gap-1.5 text-emerald-700 dark:text-emerald-400 font-medium">
                              <Award className="w-3.5 h-3.5 shrink-0" />
                              <span>{opp.stipend_or_prize}</span>
                            </div>
                          )}
                        </div>

                        {/* Eligibility */}
                        <p className="text-xs text-slate-600 dark:text-slate-400 line-clamp-2">
                          <span className="font-medium text-slate-700 dark:text-slate-300">
                            Eligibility:
                          </span>{" "}
                          {opp.eligibility}
                        </p>

                        {/* Why it fits */}
                        <p className="text-xs italic text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-800/60 rounded-lg p-2.5">
                          &ldquo;{opp.why_it_fits}&rdquo;
                        </p>

                        {/* Matched keyword chips */}
                        {opp.keyword_matches.length > 0 && (
                          <div className="flex flex-wrap gap-1">
                            {opp.keyword_matches.slice(0, 4).map((kw) => (
                              <span
                                key={kw}
                                className="px-2 py-0.5 rounded-md text-[11px] bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300"
                              >
                                {kw}
                              </span>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Footer: Source + CTA */}
                      <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2">
                        <span className="text-[11px] text-slate-400 dark:text-slate-500 truncate">
                          via {opp.source_name}
                        </span>
                        <a
                          href={opp.link}
                          target="_blank"
                          rel="noopener noreferrer"
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-medium transition-colors shrink-0"
                        >
                          Apply / View
                          <ArrowUpRight className="w-3.5 h-3.5" />
                        </a>
                      </div>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        )}

        {/* Collapsible Sources Panel */}
        <section className="max-w-6xl mx-auto">
          <div className="bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-800 shadow-sm overflow-hidden">
            <button
              type="button"
              onClick={() => setSourcesOpen((o) => !o)}
              className="w-full px-5 py-4 flex items-center justify-between text-left hover:bg-slate-50 dark:hover:bg-slate-800/50 transition-colors"
            >
              <div>
                <h2 className="text-sm font-semibold text-slate-900 dark:text-white">
                  Sources (20 trusted portals)
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Live fetch status and opportunities discovered per source
                </p>
              </div>
              {sourcesOpen ? (
                <ChevronUp className="w-4 h-4 text-slate-400" />
              ) : (
                <ChevronDown className="w-4 h-4 text-slate-400" />
              )}
            </button>

            {sourcesOpen && (
              <div className="px-5 pb-5 pt-2 border-t border-slate-100 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                {sources.map((src) => {
                  const dotClass =
                    src.status === "ok"
                      ? "bg-emerald-500"
                      : src.status === "thin"
                        ? "bg-amber-500"
                        : src.status === "failed"
                          ? "bg-rose-500"
                          : "bg-slate-300 dark:bg-slate-600";
                  return (
                    <a
                      key={src.name}
                      href={src.url}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="flex items-center justify-between gap-2 p-2.5 rounded-xl border border-slate-100 dark:border-slate-800 hover:border-indigo-300 dark:hover:border-indigo-700 transition-colors"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${dotClass}`}
                        />
                        <div className="min-w-0">
                          <p className="text-xs font-medium text-slate-800 dark:text-slate-200 truncate">
                            {src.name}
                          </p>
                          <p className="text-[11px] text-slate-400 truncate">
                            {src.category}
                          </p>
                        </div>
                      </div>
                      <span className="text-xs font-semibold text-slate-600 dark:text-slate-300 shrink-0">
                        {src.opportunitiesFound}
                      </span>
                    </a>
                  );
                })}
              </div>
            )}
          </div>
        </section>
      </main>
    </div>
  );
}
