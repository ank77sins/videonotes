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

const VALUE_FLAGS = new Set(["--depth", "--lang", "--out", "--cookies", "--batch"]);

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

    if (VALUE_FLAGS.has(arg)) {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new ArgsError(`[CLI] ${arg} needs a value → add a value after it, e.g. ${arg} <value>.`);
      i++;
      if (arg === "--depth") {
        if (!isDepth(value)) throw new ArgsError(`[CLI] --depth must be brief, standard or deep (got "${value}") → use one of those three.`);
        args.depth = value;
      } else if (arg === "--lang") {
        args.lang = value;
      } else if (arg === "--out") {
        args.out = value;
      } else if (arg === "--cookies") {
        args.cookies = value;
      } else if (arg === "--batch") {
        args.batch = value;
      }
      continue;
    }

    if (arg.startsWith("--depth=")) {
      const value = arg.slice("--depth=".length);
      if (!isDepth(value)) throw new ArgsError(`[CLI] --depth must be brief, standard or deep (got "${value}") → use one of those three.`);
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
  --depth <level>   brief | standard | deep        (default: standard)
  --lang <code>     target language, e.g. en, hi, es (default: from config)
  --out <dir>       output directory for masterpack, notes and PDF
  --cookies <file>  cookies.txt for age-restricted videos
  --batch <file>    process a text file of URLs sequentially (one per line)
  --allow-long      allow videos longer than maxVideoMinutes (default 180)
  --debug-entities  write debug/entities-<id>.json and debug/merges.txt
  --dry-run         stop after the masterpack; skip the API and the PDF
  --force           send the masterpack even if it is over the token limit
  --no-refine       skip the local LLM refinement step
  --resume          continue an interrupted job
  --json            print the result as JSON
  -h, --help        show this help
  -v, --version     show the version

WHAT HAPPENS
  Fetch -> Scrub -> Embed -> Segment -> Refine -> Masterpack -> one API call -> PDF.
  All comprehension runs on your machine. The API only formats the compressed
  masterpack, so a typical run uses a fraction of the tokens of a raw transcript.

FIRST RUN
  The local model (~1 GB) and the embedding model (~85 MB) download once to
  ~/.videonotes. Set your API key with:
    videonotes config set apiKey <your-key>
  or export INFERBASE_API_KEY.
`;
