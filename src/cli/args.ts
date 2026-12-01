import { isDepth, type Depth } from "../core/types";

export interface ParsedArgs {
  command: "run" | "config" | "models" | "help" | "version" | "costs";
  url?: string;
  depth: Depth;
  lang?: string;
  out?: string;
  cookies?: string;
  batch?: string;
  dryRun: boolean;
  force: boolean;
  noRefine: boolean;
  resume: boolean;
  json: boolean;
  allowLong: boolean;
  debugEntities: boolean;
  estimateTokens: boolean;
  chunkMinutes?: number;
  maxChunks?: number;
  enrichmentPass?: number;
  provider?: string;
  sourceLang?: string;
  configAction?: "get" | "set" | "path" | "list";
  configKey?: string;
  configValue?: string;
}

export class ArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArgsError";
  }
}

const VALUE_FLAGS = new Set([
  "--depth",
  "--lang",
  "--out",
  "--cookies",
  "--batch",
  "--chunk-minutes",
  "--max-chunks",
  "--enrichment-pass",
  "--provider",
  "--source-lang",
]);

export function parseArgs(argv: string[]): ParsedArgs {
  const args: ParsedArgs = {
    command: "run",
    depth: "standard",
    dryRun: false,
    force: false,
    noRefine: false,
    resume: false,
    json: false,
    allowLong: false,
    debugEntities: false,
    estimateTokens: false,
  };

  const positionals: string[] = [];

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];

    if (arg === "--help" || arg === "-h") {
      args.command = "help";
      return args;
    }
    if (arg === "--version" || arg === "-v") {
      args.command = "version";
      return args;
    }
    if (arg === "--dry-run") {
      args.dryRun = true;
      continue;
    }
    if (arg === "--force") {
      args.force = true;
      continue;
    }
    if (arg === "--no-refine") {
      args.noRefine = true;
      continue;
    }
    if (arg === "--resume") {
      args.resume = true;
      continue;
    }
    if (arg === "--json") {
      args.json = true;
      continue;
    }
    if (arg === "--allow-long") {
      args.allowLong = true;
      continue;
    }
    if (arg === "--debug-entities") {
      args.debugEntities = true;
      continue;
    }
    if (arg === "--estimate-tokens") {
      args.estimateTokens = true;
      continue;
    }

    if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new ArgsError(`[CLI] ${arg} needs a value → add a value after it, e.g. ${arg} <value>.`);
      i++;
      if (arg === "--depth") {
        if (!isDepth(value)) throw new ArgsError(`[CLI] --depth must be cheatsheet, brief, standard, deep or exhaustive (got "${value}") → use one of those five.`);
        args.depth = value;
      } else if (arg === "--lang") {
        args.lang = value;
      } else if (arg === "--out") {
        args.out = value;
      } else if (arg === "--cookies") {
        args.cookies = value;
      } else if (arg === "--batch") {
        args.batch = value;
      } else if (arg === "--chunk-minutes") {
        const minutes = Number(value);
        if (!Number.isFinite(minutes) || minutes < 0) throw new ArgsError(`[CLI] --chunk-minutes must be a number >= 0 (got "${value}") → e.g. --chunk-minutes 90.`);
        args.chunkMinutes = minutes;
      } else if (arg === "--max-chunks") {
        const chunks = Number(value);
        if (!Number.isFinite(chunks) || chunks < 1) throw new ArgsError(`[CLI] --max-chunks must be a whole number >= 1 (got "${value}") → e.g. --max-chunks 60.`);
        args.maxChunks = Math.floor(chunks);
      } else if (arg === "--enrichment-pass") {
        const passes = Number(value);
        if (!Number.isFinite(passes) || passes < 0) throw new ArgsError(`[CLI] --enrichment-pass must be a number >= 0 (got "${value}") → e.g. --enrichment-pass 3.`);
        args.enrichmentPass = Math.floor(passes);
      } else if (arg === "--provider") {
        args.provider = value;
      } else if (arg === "--source-lang") {
        args.sourceLang = value;
      }
      continue;
    }

    if (arg.startsWith("--depth=")) {
      const value = arg.slice("--depth=".length);
      if (!isDepth(value)) throw new ArgsError(`[CLI] --depth must be cheatsheet, brief, standard, deep or exhaustive (got "${value}") → use one of those five.`);
      args.depth = value;
      continue;
    }
    if (arg.startsWith("--lang=")) {
      args.lang = arg.slice("--lang=".length);
      continue;
    }
    if (arg.startsWith("--out=")) {
      args.out = arg.slice("--out=".length);
      continue;
    }
    if (arg.startsWith("--cookies=")) {
      args.cookies = arg.slice("--cookies=".length);
      continue;
    }
    if (arg.startsWith("--batch=")) {
      args.batch = arg.slice("--batch=".length);
      continue;
    }
    if (arg.startsWith("--chunk-minutes=")) {
      const value = arg.slice("--chunk-minutes=".length);
      const minutes = Number(value);
      if (!Number.isFinite(minutes) || minutes < 0) throw new ArgsError(`[CLI] --chunk-minutes must be a number >= 0 (got "${value}") → e.g. --chunk-minutes 90.`);
      args.chunkMinutes = minutes;
      continue;
    }
    if (arg.startsWith("--max-chunks=")) {
      const value = arg.slice("--max-chunks=".length);
      const chunks = Number(value);
      if (!Number.isFinite(chunks) || chunks < 1) throw new ArgsError(`[CLI] --max-chunks must be a whole number >= 1 (got "${value}") → e.g. --max-chunks 60.`);
      args.maxChunks = Math.floor(chunks);
      continue;
    }
    if (arg.startsWith("--enrichment-pass=")) {
      const passes = Number(arg.slice("--enrichment-pass=".length));
      if (!Number.isFinite(passes) || passes < 0) throw new ArgsError(`[CLI] --enrichment-pass must be a number >= 0 → e.g. --enrichment-pass 3.`);
      args.enrichmentPass = Math.floor(passes);
      continue;
    }
    if (arg.startsWith("--provider=")) {
      args.provider = arg.slice("--provider=".length);
      continue;
    }
    if (arg.startsWith("--source-lang=")) {
      args.sourceLang = arg.slice("--source-lang=".length);
      continue;
    }
    if (arg.startsWith("-")) throw new ArgsError(`[CLI] Unknown option: ${arg} → run videonotes --help for the full list.`);

    positionals.push(arg);
  }

  const [first, ...rest] = positionals;

  if (first === "config") {
    args.command = "config";
    const [action, key, value] = rest;
    if (!action || action === "list") args.configAction = "list";
    else if (action === "path") args.configAction = "path";
    else if (action === "get") {
      args.configAction = "get";
      args.configKey = key;
    } else if (action === "set") {
      args.configAction = "set";
      args.configKey = key;
      args.configValue = value;
    } else {
      throw new ArgsError(`[CLI] Unknown config action: ${action} → use list, get, set or path.`);
    }
    return args;
  }

  if (first === "models") {
    args.command = "models";
    return args;
  }

  if (first === "costs") {
    args.command = "costs";
    return args;
  }

  if (first === "help") {
    args.command = "help";
    return args;
  }

  args.url = first;
  return args;
}

export const HELP_TEXT = `videonotes — turn a YouTube talk into clean study notes, locally first.

USAGE
  videonotes <youtube-url> [options]
  videonotes --batch <urls.txt> [options]
  videonotes config [list|get <key>|set <key> <value>|path]
  videonotes models            Download the local Qwen2 model (~1 GB)
  videonotes costs             Show accumulated API cost estimates

OPTIONS
  --depth <level>   cheatsheet | brief | standard | deep | exhaustive (default: standard)
  --lang <code>     target language, e.g. en, hi, es (default: from config)
  --out <dir>       output directory for masterpack, notes and PDF
  --cookies <file>  cookies.txt for age-restricted videos
  --batch <file>    process a text file of URLs sequentially (one per line)
  --allow-long      process a long video in one call instead of chunking
  --chunk-minutes <n>  split videos longer than maxVideoMinutes into n-minute chunks (default 90; 0 disables)
  --max-chunks <n>  refuse videos that would need more than n chunks (default 60)
  --enrichment-pass <n>  local LLM cleanup passes per chunk (default: from the depth tier, max 3)
  --provider <name>  inferbase | custom | groq | openrouter | nvidia | gemini | freellmapi
  --source-lang <code>  force the detected source language (e.g. hi, en)
  --debug-entities  write debug/entities-<id>.json and debug/merges.txt
  --estimate-tokens print the chunk count, token totals and cost for a URL, then exit
  --dry-run         stop after the masterpack; skip the API and the PDF
  --force           lower the soft preflight warning; the 14000-token hard cap always applies
  --no-refine       skip the local LLM refinement step
  --resume          continue an interrupted job
  --json            print the result as JSON
  -h, --help        show this help
  -v, --version     show the version

WHAT HAPPENS
  Fetch -> Scrub -> Embed -> Segment -> Refine -> Masterpack -> one API call -> PDF.
  All comprehension runs on your machine. The API only formats the compressed
  masterpack, so a typical run uses a fraction of the tokens of a raw transcript.

LONG VIDEOS (30+ hours)
  Videos longer than maxVideoMinutes (default 180) are split into ~chunkMinutes
  windows (default 90). Each chunk runs the full local pipeline and makes exactly
  one small API call, then the parts are merged into a single notes.md and PDF.
  A chunk that would still exceed the 14000-token hard cap is split in half, so
  no request ever goes over the limit. The number of chunks is capped by
  maxChunks (default 60). Pass --allow-long to force a single call instead (only
  for videos that still fit the token budget).

DEPTH TIERS
  cheatsheet | brief | standard | deep | exhaustive
  The CLI prints the tier table (keep ratio, pages, API budget, local passes,
  estimated time and cost) before it starts.

FIRST RUN
  The local model (~1 GB) and the embedding model (~85 MB) download once to
  ~/.videonotes. Set your API key with:
    videonotes config set apiKey <your-key>
  or export INFERBASE_API_KEY.
`;
