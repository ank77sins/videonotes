#!/usr/bin/env node
// Non-fatal post-install health check.
//
// This script NEVER fails the install (always exits 0). It verifies that the
// packages VideoNotes needs are present and loadable, then prints a short,
// human-readable summary so a fresh `npm install` is self-explanatory:
//
//   - critical deps missing  -> tells the user exactly how to fix it
//   - optional native deps missing -> explains which feature degrades
//
// Keeping installs green matters: a missing optional native module should never
// make `npm install` look broken. The app already degrades at runtime.

import { createRequire } from "node:module";

const require = createRequire(import.meta.url);

const useColor = process.stdout.isTTY && !process.env.NO_COLOR;
const c = (code, s) => (useColor ? `\x1b[${code}m${s}\x1b[0m` : s);
const bold = (s) => c("1", s);
const green = (s) => c("32", s);
const yellow = (s) => c("33", s);
const red = (s) => c("31", s);
const dim = (s) => c("2", s);

function nodeMajor() {
  const v = process.versions.node || "0";
  return Number.parseInt(v.split(".")[0], 10) || 0;
}

function canResolve(name) {
  try {
    require.resolve(name);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

function canLoad(name) {
  try {
    require(name);
    return { ok: true };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

// `load: true` actually executes the module (catches broken native bindings).
// Resolve-only is used for heavy packages that are slow or side-effectful to load.
const checks = [
  {
    name: "better-sqlite3",
    label: "job database (web app)",
    critical: true,
    load: true,
    fix: "Needs a C++ toolchain. Install build tools and reinstall:\n" +
      "        Debian/Ubuntu:  sudo apt install -y build-essential python3\n" +
      "        macOS:          xcode-select --install\n" +
      "        Then:           npm install",
  },
  {
    name: "pdfkit",
    label: "PDF output",
    critical: true,
    load: false,
    fix: "Reinstall dependencies: npm install",
  },
  {
    name: "@huggingface/transformers",
    label: "embeddings (better notes)",
    critical: false,
    load: false,
    feature: "smarter note ranking (basic notes still work)",
  },
  {
    name: "onnxruntime-node",
    label: "embedding runtime",
    critical: false,
    load: false,
    feature: "local embeddings (basic notes still work)",
  },
  {
    name: "node-llama-cpp",
    label: "local LLM refinement",
    critical: false,
    load: false,
    feature: "on-device AI polish (use --no-refine to skip)",
  },
  {
    name: "ffmpeg-static",
    label: "slide frame extraction",
    critical: false,
    load: false,
    feature: "slide screenshots (transcript-only notes still work)",
  },
  {
    name: "youtube-dl-exec",
    label: "video download",
    critical: false,
    load: false,
    feature: "slide/audio download (transcript-only notes still work)",
  },
  {
    name: "tesseract.js",
    label: "slide OCR",
    critical: false,
    load: false,
    feature: "reading text off slides",
  },
  {
    name: "sharp",
    label: "image processing",
    critical: false,
    load: false,
    feature: "slide image handling",
  },
];

function main() {
  console.log("");
  console.log(bold("VideoNotes — checking your install"));
  console.log("");

  let criticalMissing = 0;
  let optionalMissing = 0;

  // Node version (informational; the app needs 20+).
  const major = nodeMajor();
  if (major < 20) {
    console.log(`  ${red("✗")} Node.js ${process.versions.node} ${dim("(20+ required — https://nodejs.org)")}`);
  } else {
    console.log(`  ${green("✓")} Node.js ${process.versions.node}`);
  }

  for (const check of checks) {
    const result = check.load ? canLoad(check.name) : canResolve(check.name);
    if (result.ok) {
      console.log(`  ${green("✓")} ${check.name}`);
      continue;
    }

    if (check.critical) {
      criticalMissing += 1;
      console.log(`  ${red("✗")} ${check.name} ${dim(`— ${check.label}`)}`);
      console.log(`      ${check.fix}`);
    } else {
      optionalMissing += 1;
      console.log(`  ${yellow("!")} ${check.name} ${dim(`— optional; ${check.feature}`)}`);
    }
  }

  console.log("");

  if (criticalMissing > 0) {
    console.log(red(bold("Install incomplete.")));
    console.log("  A required package did not load. Fix the item(s) marked ✗ above,");
    console.log("  then run:  npm install");
    console.log("");
  } else if (optionalMissing > 0) {
    console.log(yellow(bold("Ready — with optional features disabled.")));
    console.log("  The app runs now. Missing optional packages only affect the");
    console.log("  features listed above. To enable them, install build tools");
    console.log("  (build-essential, python3 on Linux; xcode-select on macOS),");
    console.log("  then run:  npm install");
    console.log("");
  } else {
    console.log(green(bold("All set.")) + "  Start the app with:  " + bold("npm run dev"));
    console.log("  Then open http://localhost:3000");
    console.log("");
  }
}

try {
  main();
} catch (err) {
  // A diagnostic script must never break an install.
  console.log("");
  console.log(yellow("!") + " Post-install check skipped: " + (err instanceof Error ? err.message : String(err)));
  console.log("");
}

process.exit(0);
