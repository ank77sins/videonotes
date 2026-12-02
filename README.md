# VideoNotes

Turn any YouTube video into a **study PDF** — summary, key takeaways, structured notes,
slide screenshots with OCR, and the full transcript.

Runs **entirely on your own computer**. No account, no cloud, no API key required.
Your videos, transcripts, and PDFs never leave your machine.

## Known Limitations (v1)

- **Auto-generated captions are imperfect.** ASR mishears names, numbers and
  technical terms; v1 flags the video but does not correct them.
- **Code and math are preserved, not explained.** Detection sets a flag so the
  formatter keeps identifiers and equations verbatim; it will not teach them.
- **Hinglish is detected, not translated word-for-word.** The formatter
  translates meaning; nuance can be lost.
- **Videos longer than 180 minutes are split into chunks, not rejected.** Each
  ~90-minute chunk gets its own small API call, so 30+ hour courses work without
  ever exceeding the per-call token budget. See [Long videos](#long-videos-30-hours).
- **Ambiguous entities can be merged incorrectly** (e.g. "Hastings" as person vs
  battle). The stoplist in `src/core/segment/stoplist.ts` blocks fuzzy-merging the
  most common cases; use `--debug-entities` to inspect every merge decision.
- **English is the only first-class source language.** Other languages rely on
  caption quality and the formatter's translation. Use `--source-lang` to force
  the detected source language.
- **One cloud call per chunk.** There is no multi-pass editing or fact-checking
  step — but a chunk that would exceed the token budget is split in half first.
- **No slide or visual extraction.** v1 works from the transcript alone.
- **Local refinement needs ~1 GB of RAM and disk.** It is skipped automatically
  when memory is low, or with `--no-refine`.


---

## Command line (`videonotes`)

The same pipeline is available as a CLI — handy for batches, servers, or scripting.

```bash
bun run build:cli                 # bundles to dist/cli/index.mjs
node dist/cli/index.mjs <youtube-url>
```

Or, once installed globally (`npm i -g .` / `bun link`):

```bash
videonotes https://www.youtube.com/watch?v=aircAruvnKk
```

### Options

| Flag | What it does |
| --- | --- |
| `--depth cheatsheet\|brief\|standard\|deep\|exhaustive` | How detailed the notes are (default `standard`) |
| `--lang <code>` | Target language, e.g. `en`, `hi`, `es` |
| `--source-lang <code>` | Force the detected source language (e.g. `hi`, `en`) |
| `--provider <name>` | `inferbase` \| `custom` \| `groq` \| `openrouter` \| `nvidia` \| `gemini` \| `freellmapi` |
| `--enrichment-pass <n>` | Local LLM cleanup passes per chunk (from the depth tier, max 3) |
| `--out <dir>` | Where to write `masterpack.json`, `masterpack.txt`, `notes.md`, `notes.pdf` |
| `--dry-run` | Stop after the masterpack; no API call, no PDF |
| `--force` | Never bypasses the 14,000-token hard cap; it only lowers the *soft* preflight warning |
| `--no-refine` | Skip the optional local LLM title/translation/enrichment passes |
| `--resume` | Continue an interrupted job |
| `--json` | Machine-readable result |
| `--cookies <file>` | `cookies.txt` for age-restricted videos |
| `--batch <file>` | Process a text file of URLs sequentially, writing `batch-report.json` |
| `--allow-long` | Force a single call for a long video instead of chunking (only if it still fits the token budget) |
| `--chunk-minutes <n>` | Split videos longer than `maxVideoMinutes` into `n`-minute chunks (default 90; `0` disables) |
| `--max-chunks <n>` | Refuse videos that would need more than `n` chunks (default 60) |
| `--debug-entities` | Write `debug/entities-<id>.json` and `debug/merges.txt` |

### Depth tiers

| Tier | Keeps | Target length | API budget / chunk | Local passes |
| --- | --- | --- | --- | --- |
| `cheatsheet` | 10% | ~1 page | 1,000 tokens | 2 |
| `brief` | 25% | 1–2 pages | 1,500 tokens | 1 |
| `standard` | 45% | 3–6 pages | 4,000 tokens | 2 |
| `deep` | 70% | 8–15 pages | 8,000 tokens | 3 |
| `exhaustive` | 90% | 20+ pages | 12,000 tokens | 3 |

The CLI prints the table (with the estimated cost for the video's length) before
it starts, and the app shows the same numbers next to the depth picker.

### Providers and environment variables

| Provider | Environment variables |
| --- | --- |
| `inferbase` (default) | `INFERBASE_API_KEY`, `INFERBASE_BASE_URL`, `INFERBASE_MODEL` |
| `groq` | `GROQ_API_KEY` |
| `openrouter` | `OPENROUTER_API_KEY` |
| `nvidia` | `NVIDIA_API_KEY` |
| `gemini` | `GEMINI_API_KEY` (or `GOOGLE_API_KEY`) |
| `freellmapi` | `FREELLMAPI_API_KEY`, `FREELLMAPI_BASE_URL`, `FREELLMAPI_MODEL` |
| `custom` | `CUSTOM_API_KEY`, `CUSTOM_BASE_URL`, `CUSTOM_MODEL` |

The CLI reads `VIDEONOTES_PROVIDER` to pick a provider and auto-loads the
matching key from the environment (`--provider nvidia` + `NVIDIA_API_KEY` works
with no config file). The web app uses the provider selected in Settings and
falls back to that provider's environment key when no key is pasted; a key
pasted in the UI always takes precedence.

If the primary provider fails, VideoNotes automatically falls back to the next
provider in the chain (`freellmapi` → `inferbase` → local-only) when a key for it
is present.

### Model auto-switch

If the model you picked does not answer, VideoNotes does not silently fall back
to offline notes:

1. Pressing **Load video** probes the selected model in the background.
2. If it does not answer, the probe asks the same provider for its model list
   and switches to a model that replies — the app shows a toast and saves the
   working model plus the working ones as fallbacks.
3. The same probe runs again when a job starts, so a model that died in between
   is replaced before any notes are written.
4. If no model answers at all, the job says so explicitly instead of quietly
   producing device-only notes.

### Commands

```bash
videonotes config list                     # show settings
videonotes config set apiKey <key>         # or export INFERBASE_API_KEY
videonotes config set apiModel <model>     # or export INFERBASE_MODEL
videonotes config path                     # where config.json lives
videonotes models                          # pre-download the local Qwen2 model (~1 GB)
```

### The pipeline

```
FETCH -> SCRUB -> EMBED -> SEGMENT -> REFINE -> EMIT -> API -> PDF
```

1. **FETCH** — transcript, metadata, chapters and SponsorBlock ranges in parallel.
   Music videos and caption-less videos are rejected.
2. **SCRUB** (~100 ms) — drop sponsors, filler words, duplicate and promo lines,
   and teacher meta-commentary ("as I mentioned", "let me show you", "so here we
   have", "next we'll look at", "you can see that") without touching the facts.
3. **EMBED** — `Xenova/all-MiniLM-L6-v2` vectors, batched, cached on disk.
4. **SEGMENT** — chapter detection (YouTube chapters, else cosine text-tiling) and
   entity clustering. Every mention of the same entity is merged under one subtopic
   with all its timestamps — so "the viceroy at 0:45 and again at 51:40" appears once.
5. **REFINE** (optional) — local `Qwen2-1.5B-Instruct` Q4_K_M rewrites generic titles,
   translates, and then runs up to three enrichment passes (cleanup → coherence →
   tightening) on the masterpack. Skipped automatically on low memory or with
   `--no-refine`.
6. **EMIT** — writes `masterpack.json` and a token-efficient `masterpack.txt`.
7. **API** — **one** call to your provider, on the masterpack only. A token-budget
   table is printed first; preflight warns above the depth budget and **refuses
   above 14,000 tokens, always** (`--force` cannot bypass it). The estimated cost
   is logged and accumulated in `~/.videonotes/costs.json` (see `videonotes costs`).
8. **PDF** — rendered locally with pdfkit; every timestamp is a clickable deep link.

### Translations

The target language is enforced at three levels:

- the API prompt always states the target language explicitly,
- the local refiner re-checks the language of what it produced and retries once
  with a strict "translate every sentence" prompt,
- the API response is language-detected afterwards. If it does not match the
  target, the model is **re-asked once** to translate the whole answer (the extra
  call is counted in the chunk's token/cost totals). A mismatch that survives the
  retry is reported in the job state, on the console, and as a note on the PDF
  cover.

Language names are resolved from a map of 40+ languages (`Italian`, `Turkish`,
`Vietnamese`, …) and ISO codes/regions (`it`, `zh-CN`) pass through. A name that
is not in the map is sent to the model verbatim instead of silently falling back
to English, so an unusual target still gets translated rather than ignored.

Use `--source-lang hi` (or set `sourceLangFallback`) when the automatic
detection guesses wrong.

### Long videos (30+ hours)

A single API call can only hold so many tokens. Instead of rejecting long
lectures, VideoNotes splits any video longer than `maxVideoMinutes` (default 180)
into ~`chunkMinutes` windows (default 90):

- Each chunk runs the full local pipeline (scrub → embed → segment → optional
  refine) and makes **exactly one small API call** — so no single call ever
  approaches the token limit.
- If a chunk still comes out over the budget, it is **split in half** and each
  half gets its own call, so no request ever exceeds 14,000 tokens.
- Chunks are processed **sequentially** (never in parallel) to protect the CPU,
  with a short pause between calls.
- Before any call, it prints the chunk count and a **rough upper-bound cost** for
  the whole video.
- Every chunk is saved under `<job>/chunks/NN/` with its own `notes.md` and
  `masterpack.json`. The parts are then merged into one `notes.md`,
  `masterpack.json` and `notes.pdf` with a single cover and contents page.
- `--resume` skips chunks that already finished, so an interrupted 30-hour run
  picks up where it stopped.
- The chunk count is capped by `maxChunks` (default 60). If a video would exceed
  the cap, the web app automatically widens the chunk window (and tells you) so
  very long inputs still run instead of failing; the CLI can also raise
  `--chunk-minutes` / `--max-chunks` explicitly.
- Every chunk records its own input/output token count and whether it made an
  API call, and the run prints a per-chunk token breakdown.

```bash
# 36-hour course, 60-minute chunks, allow up to 50 chunks
videonotes "https://www.youtube.com/watch?v=XXXX" --chunk-minutes 60 --max-chunks 50
```

Use `--allow-long` only to force the old single-call behaviour for a video that
still fits the budget; it bypasses chunking entirely.

### First run

Two models download once into `~/.videonotes`:

| Model | Size | Used for |
| --- | --- | --- |
| `Xenova/all-MiniLM-L6-v2` | ~85 MB | Embeddings (segmentation) |
| `Qwen2-1.5B-Instruct Q4_K_M` | ~1 GB | Optional title/translation refinement |

Everything else is CPU-only. The pipeline uses `cores - 1` threads and pauses between
batches so your laptop stays responsive.

### CPU safety

- `maxThreads` defaults to `cores - 1`; it never saturates every core.
- The local LLM is skipped when free memory drops below 2 GB.
- Set `pauseOnBattery: true` to wait for AC power before the embedding stage.
- Progress is real: it never jumps more than 5% except at stage boundaries, and the
  ETA is computed from measured throughput.

### Debugging entity merges

Pass `--debug-entities` to dump what the segmenter saw. It writes two files to
`debug/` in the current directory:

- `debug/entities-<videoId>.json` — every block, its timestamp, text and extracted entities.
- `debug/merges.txt` — each canonical entity and the variants that were merged into it
  (e.g. `neural networks <- neural networks | networks | neural`).

---

## Quick start

You need [Node.js 20+](https://nodejs.org) (or [bun](https://bun.sh)). That's it —
no database, account, or API key is required to start.

```bash
git clone https://github.com/ank77sins/videonotes.git
cd videonotes
npm install
npm run dev
```

Open **http://localhost:3000** and paste a YouTube link. Everything runs on your machine.

### Guided first run

On the first launch the app opens a setup step: add a free API key or point it at
Ollama, it verifies the key, benchmarks the available models and auto-picks the
strongest one that answers. You can skip this to use basic offline mode and add a
key later in **AI settings**.

After a transcript loads, a short **study brief** wizard runs:

1. **Subject** — guessed from the video title, which you confirm or correct.
2. **Your needs** — goal (competitive exam / revision / general / research), exam
   name, level, language, plus a few subject-specific questions (e.g. which
   country's history, which era). The questions are generated by the model, with a
   built-in question bank as a fallback when AI is off.
3. **Research** — Wikipedia and DuckDuckGo look up the subject so names and dates
   are correct. This is editable and used only to fix the notes, never to pad them.
4. **Format** — cheatsheet, detailed summary, flashcards, or an MCQ quiz with an
   answer key, plus the depth.

The brief (your answers + the web facts) is stored with the job and **deleted as
soon as the PDF is finished** (or fails). Your exam/level/format defaults are
remembered in the browser and pre-fill the wizard next time. Nothing is sent to
any server beyond the model you configured.

`package-lock.json` is committed, so `npm install` resolves the exact same dependency
tree every time. Using [bun](https://bun.sh)? `bun install` works too — it uses `bun.lock`.

When the install finishes it prints a short health check. A missing **optional**
native module (slides, local AI) only disables that feature — the app still runs.
A missing **required** module (the job database, PDF output) is called out with the
exact fix.

**Something looks broken after a pull?** Clear the stale install and cache:

```bash
rm -rf node_modules .next
npm install
npm run dev
```

That resolves nearly every `Module not found` error.

### CLI

Prefer the terminal? The same pipeline is a command:

```bash
npm run videonotes -- https://www.youtube.com/watch?v=aircAruvnKk
```

Outputs (`masterpack.json`, `masterpack.txt`, `notes.md`, `notes.pdf`) land in
`~/.videonotes/cache/output/<videoId>-<depth>/`, or pass `--out <dir>`.

For AI-written notes (optional), open **Settings** in the web app, or set a key once:

```bash
npm run videonotes -- config set apiKey <your-key>
```

**First run** downloads the embedding model (~85 MB) and, unless you pass
`--no-refine`, the local Qwen2 model (~1 GB) — about **1.1 GB total** — once, into
`~/.videonotes`.

| Command | What it does |
| --- | --- |
| `npm run videonotes -- <url>` | Run the full pipeline on one video |
| `npm run videonotes -- <url> --dry-run` | Stop after the masterpack (no API, no PDF) |
| `npm run videonotes -- --batch urls.txt` | Run many URLs sequentially |
| `npm run videonotes -- costs` | Show accumulated API cost estimates |
| `npm run validate` | Run the validation battery (fill in URLs first) |
| `npm test` | Unit tests (entity merge, rejection rules) |

---

## Validation

`npm run validate` runs `test/validation-battery.ts` against the fixtures in
`test/validation-fixtures.ts`. Each fixture is scored 1–5 by hand; reports are
written to `validation/<slug>/report.md` and summarised in `validation/index.md`.
The v1 target is **12 of 20 fixtures scoring 3/5 or higher**.

---

## AI notes — pick your speed

Without any setup the app writes solid notes using a built-in extractive summarizer.
For AI-written notes, open **Settings** and pick a provider.

### Fastest: hosted models (seconds)

| Provider | Key from | Why |
| --- | --- | --- |
| **NVIDIA NIM** | [build.nvidia.com](https://build.nvidia.com) | Very fast hosted models, generous free tier |
| **Groq** | [console.groq.com](https://console.groq.com) | Fastest hosted inference available |
| **Google Gemini** | [aistudio.google.com](https://aistudio.google.com) | Free, long context |
| **OpenRouter** | [openrouter.ai](https://openrouter.ai) | Many models, some free |
| **FreeLLMAPI** | [freellmapi.com](https://freellmapi.com) | Free OpenAI-compatible endpoint, no key required for the free tier |
| **Custom / free LLM API** | your provider | Any [OI]-compatible endpoint: base URL + key + model |

For **Inferbase**, choose *Custom / free LLM API* and fill in:

| Field | Value |
| --- | --- |
| API key | the key from your Inferbase dashboard |
| API base URL | `https://api.inferbase.ai/v1` |
| Model | click **Load models**, then pick `auto` (or a specific model) |

Click **Load models** for any provider to see the exact model names it serves —
no guessing required.

Hosted providers process transcript sections **6 at a time** and handle the whole
transcript in a single pass, so a 20-minute video typically finishes in **10–30 seconds**.

### What the PDF looks like

The AI rebuilds the transcript as a structured document instead of a transcript dump:

- **Cover**, then a **Contents** page listing every section.
- **Overview** (2–4 lines) and up to **5 Key Takeaways**, all taken from the video.
- **Sections** with descriptive headings (never "Part 1"), written as short
  paragraphs, bullet lists, numbered steps for procedures, and tables for
  comparisons or numbers.
- **Sub-headings** where a topic breaks into smaller points.
- Optional **Review Questions**, and one line listing excluded sponsor/promo segments.

Rules the model follows: no information loss, no invented content, no commentary,
filler removed, garbled speech marked `[unclear: ...]`, and the speaker's
unverified claims attributed to them. If the AI call fails, the PDF is built in
basic offline mode and says so on the cover.

### Private: local with Ollama (minutes)

Everything stays on your machine. Install [Ollama](https://ollama.com/download):

```bash
ollama pull llama3.2:3b      # ~2 GB, runs on 8 GB RAM laptops
ollama serve                 # usually already running
```

In the app: **Settings → Provider → Ollama (local)** — the model dropdown lists
whatever you have installed. Click **Test connection** to confirm.

| Model | Download | RAM to run | Notes |
| --- | --- | --- | --- |
| `llama3.2:1b` | ~1.3 GB | 4 GB | Fastest, weakest |
| `llama3.2:3b` | ~2 GB | 8 GB | Good default for small laptops |
| **`qwen2.5:7b`** | **~4.7 GB** | **12–16 GB** | **Best pick if you have 16 GB** — strongest at strict JSON |
| `llama3.1:8b` | ~4.9 GB | 16 GB | Good all-rounder |
| `mistral` | ~4.1 GB | 12 GB | Fast, older |

**Skip vision models** (`llava`, `qwen2.5vl`). Slide captions are built from OCR text,
so a vision model costs several GB for little benefit.

Check whether Ollama is using your GPU:

```bash
ollama ps        # PROCESSOR column: 100% GPU = fast, 100% CPU = slow
```

### Switching or removing models

```bash
ollama list                  # see what's installed
ollama pull qwen2.5:7b       # download a better one (old one stays)
ollama rm llama3.2:3b        # delete the old one to free disk space
```

Then in the app: **Settings → Ollama → Refresh list → pick the new model → Save**.

---

## What you get in the PDF

- Cover page with title, author, and video link
- Table of contents
- Summary and key takeaways
- Structured sections with timestamps
- Slide screenshots with OCR text and captions
- Full transcript
- Correct rendering for non-Latin scripts (Devanagari, Arabic, CJK)

## Requirements

| Thing | Needed? | Notes |
| --- | --- | --- |
| Node.js 20+ | **Yes** | https://nodejs.org |
| ffmpeg | Recommended | Needed for slide capture. `brew install ffmpeg` / `apt install ffmpeg` / `winget install Gyan.FFmpeg` |
| Ollama | Optional | For local AI notes |
| Python / yt-dlp | No | Bundled via npm |

The app works without ffmpeg — it just skips the slides section.

## How it works

1. Fetches the transcript from YouTube.
2. Downloads the video and extracts slide frames (ffmpeg), de-duplicates them, and
   runs OCR (Tesseract) plus optional captions.
3. Summarizes and structures the content (local Ollama, a cloud key, or built-in).
4. Renders a PDF (pdfkit) with embedded fonts.

History and generated PDFs are stored locally in `data/` (SQLite). Delete that folder
to reset. Nothing is uploaded anywhere.

## Troubleshooting

**"No transcript available"** — the video has captions disabled. Use the paste-transcript
option, or upload a `.srt` / `.vtt` file.

**Slides are missing** — ffmpeg isn't installed. See Requirements above.

**Ollama errors** — make sure `ollama serve` is running and the model is pulled
(`ollama list`). The app defaults to `http://localhost:11434`.

**Port already in use** — `npm run dev -- -p 3001`.

## Deploying instead of running locally?

See [DEPLOY.md](./DEPLOY.md) for Docker / Render / Railway / Fly instructions.

## License

MIT
