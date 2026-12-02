import fs from "node:fs";
import path from "node:path";
import { TRUSTED_SOURCES } from "../config/sources";
import { tinyfishFetchUrls } from "../lib/tinyfish";

function loadEnvFile(filename: string) {
  const fullPath = path.resolve(process.cwd(), filename);
  if (!fs.existsSync(fullPath)) return;
  const content = fs.readFileSync(fullPath, "utf8");
  for (const line of content.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith("#")) continue;
    const eqIdx = trimmed.indexOf("=");
    if (eqIdx === -1) continue;
    const key = trimmed.slice(0, eqIdx).trim();
    const rawVal = trimmed.slice(eqIdx + 1).trim();
    const val = rawVal.replace(/^["']|["']$/g, "");
    if (!process.env[key]) {
      process.env[key] = val;
    }
  }
}

async function main() {
  loadEnvFile(".env.local");
  loadEnvFile(".env");

  if (!process.env.TINYFISH_API_KEY) {
    console.error(
      "Error: TINYFISH_API_KEY is not set. Add it to .env.local and try again."
    );
    process.exit(1);
  }

  console.log(`Testing ${TRUSTED_SOURCES.length} trusted sources via TinyFish Fetch...\n`);

  const urls = TRUSTED_SOURCES.map((s) => s.url);
  const { pages, errors } = await tinyfishFetchUrls(urls, { skipCache: true });

  const rows = TRUSTED_SOURCES.map((src) => {
    const page = pages.get(src.url);
    const err = errors.get(src.url);

    if (!page || err) {
      return {
        name: src.name,
        status: "failed",
        chars: 0,
        preview: (err || "Fetch failed").replace(/\s+/g, " ").slice(0, 120),
      };
    }

    const chars = page.text.length;
    const status = chars >= 500 ? "ok" : "thin";
    const preview = page.text.replace(/\s+/g, " ").trim().slice(0, 120);

    return {
      name: src.name,
      status,
      chars,
      preview,
    };
  });

  console.table(rows);

  const okCount = rows.filter((r) => r.status === "ok").length;
  const thinCount = rows.filter((r) => r.status === "thin").length;
  const failedCount = rows.filter((r) => r.status === "failed").length;
  console.log(
    `\nSummary: ${okCount} ok, ${thinCount} thin (<500 chars), ${failedCount} failed`
  );
}

main().catch((err) => {
  console.error("Fatal error:", err);
  process.exit(1);
});
