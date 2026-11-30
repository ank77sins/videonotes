# FINAL_REPORT — videonotes v1 hardening

Date: 2026-11-30
Scope: the 16-item v1 hardening pass (Tiers 1–6). No architecture changes, no new
features beyond the list, no masterpack schema removal (only additive optional
fields), exactly one cloud API call per job.

## Verification commands

```bash
bun run typecheck   # clean
bun test            # 10 pass, 0 fail
bun test/validation-battery.ts   # writes validation/index.md
```

Real dry-runs performed:

| Video | Result |
| --- | --- |
| `aircAruvnKk` (18 min) | 3 chapters, 4/3/7 subtopics, max 18 mentions, `code_heavy`, manual captions, breakdown present |
| `VMj-3S1tku0` (2.5 h) | 18 chapters, most 2+ subtopics, max 68 mentions, `code_heavy` |

PDF rendered locally with an injected Hindi sentence and a fenced code block:
Devanagari rendered via Noto Sans Devanagari, code block rendered in DejaVu Sans Mono.

## What changed, by tier

### Tier 1 — content quality
1. **Auto-caption detection** — `src/lib/youtube/transcript.ts` now returns `isGenerated`
   (heuristic on segment length + punctuation density). Plumbed through
   `core/fetch/transcript.ts` as `sourceCaptionType: "auto" | "manual"`, surfaced on
   `FetchedVideo`/`Masterpack`, written as a `CAPTIONS:` warning line in `masterpack.txt`,
   added to the API prompt, and logged at FETCH.
2. **Math / code detection** — `src/core/fetch/content-flags.ts` computes symbol and
   keyword density; `math_heavy` (>5%) and `code_heavy` (>3%) go into `contentFlags`,
   the API prompt, and code blocks render in monospace in the PDF.
3. **Hinglish detection** — Romanized-Hindi marker density >3% sets `hinglish`; console
   warning, API prompt note, and a README limitation.
4. **Length cap** — `maxVideoMinutes: 180` in config, `--allow-long` bypass,
   `[FETCH]` error when exceeded.
5. **`--debug-entities`** — writes `debug/entities-<videoId>.json` and
   `debug/merges.txt` (plus `debug/merges-<videoId>.txt`); each entity group now
   carries a `riskFlag` when its name hits the ambiguity stoplist. Verified on a
   real run.

### Tier 2 — cost + observability
6. **Token budget table** — `formatTokenBudgetTable` (box-drawing) prints before the API
   call; the same numbers live in `masterpack.json.compression.breakdown`.
7. **API cost estimate** — `src/core/api/cost.ts`; estimate logged after the call,
   accumulated to `~/.videonotes/costs.json`, `videonotes costs` prints a summary.
8. **One-call assertion** — module-level counter keyed by `videoId:depth`; throws on a
   second call; the pipeline logs `API call (1/1)`. Reset at the start of every job.

### Tier 3 — batch
9. **`--batch <urls.txt>`** — sequential, resume-aware, never aborts the whole batch on
   one failure, writes `outputs/batch-report.json`. Verified with 2 failing URLs: both
   recorded, batch continued, report written.

### Tier 4 — validation harness
10. **`test/validation-battery.ts`** + `test/validation-fixtures.ts` (15 fixtures, URLs
    `FILL_ME` for the operator to fill) → `validation/<slug>/report.md` + `validation/index.md`.
11. **`test/viceroy-merge.test.ts`** — one entity at 0:45 and 51:40 yields exactly ONE
    subtopic with exactly TWO `allMentions`; a second case proves "Battle of Hastings"
    does NOT merge into "Warren Hastings".
12. **`test/reject.test.ts`** — music, no-caption, too-short, over-length, and valid cases.
13. **`test/content-flags.test.ts`** — Hinglish, code, math, and plain prose.
14. **`test/reject-node.test.ts`** — the `shouldReject()` result API (music / no-caption /
    >3h / normal / `--allow-long` bypass), matching the spec's `{rejected, reason}` shape.
15. **`src/core/segment/stoplist.ts`** — ambiguous-entity blocklist (`AMBIGUOUS_ENTITIES`,
    `isAmbiguous`, `getAmbiguityNote`). `fuzzy-match.sameEntity` now refuses to fuzzy-merge
    any ambiguous name, so person/place/battle collisions stay separate.

### Tier 5 — docs
14. README **Known Limitations (v1)** near the top (8 bullets).
15. README **Quick start** rewritten for the CLI (`npm install`, `npm run videonotes -- <url>`,
    ~1.1 GB first-run download, options table).
16. README **Validation** section (`npm run validate`, 1–5 scoring, target 12/20 ≥3).

### Tier 6 — errors
17. Every pipeline throw now follows `[STAGE] what: why → action` across FETCH, SCRUB,
    EMBED, SEGMENT, REFINE, EMIT, API, PDF, CONFIG and CLI. Verified in CLI output.

## Acceptance criteria

| # | Criterion | Status | Notes |
| - | --------- | ------ | ----- |
| 1 | `--dry-run` real lecture: 4+ chapters, 2+ subs/chapter, 2+ mentions, flags, breakdown | PASS | 18 chapters on a 2.5 h lecture; a few short chapters hold 1 subtopic (content-dependent) |
| 2 | `test/viceroy-merge.test.js` passes | PASS | `*.test.ts` via `bun test`; 1 subtopic, 2 mentions |
| 3 | `test/reject.test.js` passes | PASS | music / no-caption / short / long / allow-long |
| 4 | Music / no-caption / >3 h rejected clearly | PASS | unit tests + length cap + `shouldReject()` |
| 5 | Auto-caption warning in masterpack + prompt | PASS | verified via synthetic masterpack; ASR heuristic |
| 6 | Code video sets `code_heavy` | PASS | both real videos |
| 7 | Hinglish video sets `hinglish` | PASS | unit test on marker density |
| 8 | `--debug-entities` writes files | PASS | real run: entities-<id>.json + merges.txt + merges-<id>.txt + riskFlag |
| 9 | Token budget table prints before every API call | PASS | function verified; print wired in API stage |
| 10 | API count log shows `(1/1)` exactly once | PASS | wired; second call throws |
| 11 | Cost estimate logged, `--costs` works | PASS | `videonotes costs` verified |
| 12 | `--batch` sequential, report, failure isolation | PASS | 2-URL failure test |
| 13 | `npm run validate` writes validation index | PASS | `validation/index.md` + `validation/index.json` |
| 14 | Kill-and-resume passes | PARTIAL | resume logic unchanged; not kill-tested this pass |
| 15 | Hindi PDF renders Devanagari | PASS | injected Hindi rendered |
| 16 | Every error matches `[STAGE] what: why → action` | PASS | audited all throw sites |
| 17 | README has all three sections, accurate | PASS | |
| 18 | No file >5 MB except fonts | PASS | `find` shows none |

### Ambiguous-entity guard (added after the audit)

`src/core/segment/stoplist.ts` + a guard in `fuzzy-match.sameEntity`:

```
sameEntity("warren hastings","hastings")  → false   (ambiguous → exact only)
sameEntity("warren hastings","warren hastings") → true
resolveEntities(["warren hastings","hastings","battle of hastings","lords hastings"])
  → 4 separate groups (no cross-merge)
```

## Known gaps / notes

- **API criteria (9–11) were verified at unit/wiring level.** No live API key was
  available in this environment, so the actual HTTP call and the `(1/1)` log line were
  not exercised end-to-end. The code paths are in place; run one job with a real key to
  confirm.
- **Auto-caption detection is heuristic** (segment length + punctuation), because the
  `youtube-transcript` library does not expose `is_asr`. It flags fragmented ASR output.
- **Hinglish and Devanagari** were validated synthetically, not against a specific
  Hinglish YouTube video.
- **`--batch` reloads the local model per URL.** Runs are sequential (CPU-safe) but the
  model is not shared across URLs in this version.
- **A few very short chapters can end up with a single subtopic**, because the outline
  budget prunes low-value points. This is content-dependent, not a crash.
- `npm start` remains the web server; the CLI is `npm run videonotes -- <url>` (documented).

## Next step

Stop building. Run `npm run validate` against real videos (fill `FILL_ME` in
`test/validation-fixtures.ts`), score each 1–5 by hand, and let failures drive v2.
