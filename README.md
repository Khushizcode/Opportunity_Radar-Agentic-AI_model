# Opportunity Radar

Opportunity Radar helps Indian college students discover **currently open** internships, hackathons, competitions, scholarships, fellowships, and open-source programs matched to their profile using live web data.

It combines:
- **Google Gemini** (`@google/genai`) to understand your profile, triage promising search results, and extract/score live opportunities.
- **TinyFish Search & Fetch** (`api.search.tinyfish.ai` & `api.fetch.tinyfish.ai`) to search trusted Indian & global portals and extract clean page text on the server.
- **Server-Sent Events (SSE)** via `POST /api/radar` to stream live progress to the UI.

## Setup (4 Steps)

1. **Install dependencies**
   ```bash
   npm install
   ```

2. **Add your API keys to `.env.local`**
   Copy `.env.example` to `.env.local` and fill in your keys:
   ```bash
   cp .env.example .env.local
   ```
   Required variables:
   - `TINYFISH_API_KEY`
   - `GEMINI_API_KEY`
   - `GEMINI_MODEL` (optional, defaults to `gemini-3.5-flash-lite`)

3. **Test all 20 trusted sources**
   ```bash
   npm run test:sources
   ```
   This fetches all 20 source URLs via TinyFish Fetch and prints a table showing `name`, `status` (`ok`, `thin`, `failed`), `chars`, and the first 120 characters of extracted text.

4. **Start the dev server**
   ```bash
   npm run dev
   ```
   Open [http://localhost:3000](http://localhost:3000).

## Adding or Removing Sources

All 20 portals live in [`config/sources.ts`](config/sources.ts). Each entry has:
```ts
{
  name: string;
  url: string;
  domain: string;
  category: "Internships" | "Hackathons" | "Competitions" | "Scholarships" | "Fellowships" | "Open Source";
  jsHeavy: boolean;
}
```
Edit `TRUSTED_SOURCES` in `config/sources.ts` to add, remove, or update portals—both the `/api/radar` pipeline and `npm run test:sources` read from this file.

> **Note on `jsHeavy` sources:** Some portals marked `jsHeavy: true` (such as Unstop, Kaggle, DoraHacks, Hack2skill, or Buddy4Study) rely heavily on client-side rendering or dynamic infinite scroll, so TinyFish Fetch may occasionally return thin text (`< 500` chars). These are prime candidates for upgrading to the **TinyFish Agent API** (`https://agent.tinyfish.ai/v1/automation/run-sse`) in a future version.
