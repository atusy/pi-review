#!/usr/bin/env node
"use strict";

const { spawn } = require("child_process");
const path = require("path");
const { createRequire } = require("module");

// Shared API object so internal calls can be stubbed in tests.
const api = {};

// ---------------------------------------------------------------------------
// Option sets (based on pi-coding-agent CLI)
// ---------------------------------------------------------------------------
const PI_BOOLEAN_OPTIONS = new Set([
  "-p", "--print",
  "-c", "--continue",
  "-r", "--resume",
  "--no-session",
  "--no-builtin-tools", "-nbt",
  "--no-tools", "-nt",
  "--no-extensions",
  "--no-skills",
  "--no-prompt-templates",
  "--no-themes",
  "-nc", "--no-context-files",
  "--verbose",
  "-a", "--approve",
  "-na", "--no-approve",
  "-h", "--help",
  "-v", "--version",
]);

const PI_VALUED_OPTIONS = new Set([
  "--mode",
  "--export",
  "--provider",
  "--model",
  "--api-key",
  "--thinking",
  "--models",
  "--session",
  "--fork",
  "--session-dir",
  "--tools", "-t",
  "--exclude-tools", "-xt",
  "-e", "--extension",
  "--skill",
  "--prompt-template",
  "--theme",
  "--system-prompt",
  "--append-system-prompt",
  "-n", "--name",
  // pi-review alias handled before mapping
  "--session-id",
]);

const PI_REVIEW_VALUED_OPTIONS = new Set(["--limit", "--session-id"]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function escapeXml(text) {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isValuedPiOption(name) {
  return PI_VALUED_OPTIONS.has(name) || PI_REVIEW_VALUED_OPTIONS.has(name);
}

function isBooleanPiOption(name) {
  return PI_BOOLEAN_OPTIONS.has(name);
}

function findPiBin() {
  if (process.env.PI_REVIEW_PI_BIN) {
    return process.env.PI_REVIEW_PI_BIN;
  }

  try {
    const req = createRequire(__filename);
    const pkgPath = req.resolve("@earendil-works/pi-coding-agent/package.json");
    const pkg = req(pkgPath);
    if (pkg.bin && pkg.bin.pi) {
      return path.resolve(path.dirname(pkgPath), pkg.bin.pi);
    }
  } catch {
    // fall through
  }

  return "pi";
}

function getPiCommand() {
  const bin = findPiBin();
  const ext = path.extname(bin).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { cmd: process.execPath, baseArgs: [bin] };
  }
  return { cmd: bin, baseArgs: [] };
}

function runPi(extraArgs, stdinText) {
  const { cmd, baseArgs } = getPiCommand();
  const args = [...baseArgs, ...extraArgs];

  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      env: {
        ...process.env,
        PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK || "1",
      },
    });

    let stdout = "";
    let stderr = "";

    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk) => { stdout += chunk; });
    proc.stderr.on("data", (chunk) => { stderr += chunk; });

    if (stdinText !== undefined && stdinText !== null) {
      proc.stdin.write(stdinText);
    }
    proc.stdin.end();

    proc.on("error", (err) => {
      reject(new Error(`Failed to spawn pi-coding-agent (${cmd} ${args.join(" ")}): ${err.message}`));
    });

    proc.on("close", (code) => {
      if (code !== 0) {
        const err = new Error(`pi-coding-agent exited with code ${code}`);
        err.stdout = stdout;
        err.stderr = stderr;
        err.code = code;
        reject(err);
      } else {
        resolve(stdout);
      }
    });
  });
}

function showHelp() {
  console.log(`Usage: pi-review [global-options] <subcommand> [args]

A wrapper around pi-coding-agent for multi-aspect code reviews.

Subcommands:
  exec --limit <N> <msg>
      Prepare up to N independent review aspects for <msg>, then run
      orchestrate internally and return the final report.

  orchestrate <msg1> [<msg2> ... <msgN>]
      Run N independent pi-coding-agent reviews in parallel, fact-check the
      results, and emit a consolidated report.

Global options:
  All pi-coding-agent CLI options are accepted and forwarded to every
  underlying pi-coding-agent invocation.

  --session <id> and --session-id <id> are treated specially:
  they are converted to --fork <id> so that every review spawns a fresh
  session branched from the given session.

Environment:
  PI_REVIEW_PI_BIN    Path to the pi-coding-agent executable (default: resolved
                      from the installed package, or "pi" on PATH)
`);
}

function showSubcommandHelp(subcommand) {
  if (subcommand === "exec") {
    console.log(`Usage: pi-review [global-options] exec --limit <N> <msg>

Prepare up to N review aspects for the given message, then run orchestrate.
`);
  } else if (subcommand === "orchestrate") {
    console.log(`Usage: pi-review [global-options] orchestrate <msg1> [<msg2> ... <msgN>]

Run each message as an independent review in parallel and produce a
fact-checked consolidated report.
`);
  } else {
    showHelp();
  }
}

// ---------------------------------------------------------------------------
// Argument parser
// ---------------------------------------------------------------------------
function parseOption(token, nextToken) {
  // Handles --key=value, --key, -k, -k=value
  const eq = token.indexOf("=");
  if (eq !== -1) {
    const name = token.slice(0, eq);
    const value = token.slice(eq + 1);
    return { name, value, consumedNext: false, hasValue: true };
  }

  if (isValuedPiOption(token)) {
    return { name: token, value: nextToken, consumedNext: true, hasValue: true };
  }

  return { name: token, value: undefined, consumedNext: false, hasValue: false };
}

function parseArgs(argv) {
  const globalTokens = [];
  let subcommand = null;
  let limit = null;
  let limitCandidate = null;
  const messages = [];

  let i = 0;
  let expecting = null; // { name: string, target: 'global' | 'sub' }

  function pushGlobal(name, value) {
    // Map --session / --session-id to --fork
    if (name === "--session" || name === "--session-id") {
      globalTokens.push("--fork", value);
    } else {
      globalTokens.push(name, value);
    }
  }

  function setLimitCandidate(value) {
    limitCandidate = value;
    if (subcommand === "exec") {
      limit = value;
    }
  }

  while (i < argv.length) {
    const tok = argv[i];

    if (expecting) {
      const val = tok;
      if (expecting.target === "sub" && expecting.name === "--limit") {
        setLimitCandidate(val);
      } else if (expecting.target === "global") {
        pushGlobal(expecting.name, val);
      }
      expecting = null;
      i++;
      continue;
    }

    if (tok === "--") {
      i++;
      if (subcommand === null && i < argv.length) {
        subcommand = argv[i];
        i++;
      }
      while (i < argv.length) {
        messages.push(argv[i]);
        i++;
      }
      break;
    }

    if (tok.startsWith("-")) {
      const next = i + 1 < argv.length ? argv[i + 1] : undefined;
      const parsed = parseOption(tok, next);

      if (parsed.hasValue) {
        // Value is either inline (--foo=bar) or from the next token
        if (parsed.name === "--limit") {
          setLimitCandidate(parsed.value);
        } else {
          pushGlobal(parsed.name, parsed.value);
        }
        i += parsed.consumedNext ? 2 : 1;
      } else {
        // No value yet; determine if it needs a value
        if (parsed.name === "-h" || parsed.name === "--help") {
          if (subcommand) showSubcommandHelp(subcommand);
          else showHelp();
          process.exit(0);
        }

        if (parsed.name === "--limit") {
          expecting = { name: "--limit", target: "sub" };
        } else if (isValuedPiOption(parsed.name)) {
          expecting = { name: parsed.name, target: "global" };
        } else if (isBooleanPiOption(parsed.name)) {
          globalTokens.push(parsed.name);
          i++;
        } else {
          // Unknown option: if the next token looks like a value, consume it;
          // otherwise assume it is a boolean flag and forward as-is.
          if (next !== undefined && !next.startsWith("-")) {
            globalTokens.push(parsed.name, next);
            i += 2;
          } else {
            globalTokens.push(parsed.name);
            i++;
          }
        }
      }
      continue;
    }

    // Positional token
    if (subcommand === null) {
      if (tok !== "exec" && tok !== "orchestrate") {
        throw new Error(`Unknown subcommand: ${tok}`);
      }
      subcommand = tok;
      if (subcommand === "exec" && limitCandidate !== null) {
        limit = limitCandidate;
      }
      i++;
      continue;
    }

    // After subcommand: first positional starts the message list
    messages.push(tok);
    i++;
    // Continue collecting remaining tokens as messages
    while (i < argv.length) {
      messages.push(argv[i]);
      i++;
    }
    break;
  }

  if (expecting) {
    throw new Error(`Missing value for option ${expecting.name}`);
  }

  if (limitCandidate !== null && subcommand !== null && subcommand !== "exec") {
    throw new Error("--limit is only valid with the exec subcommand");
  }

  return { globalTokens, subcommand, limit, messages };
}

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------
async function generateAspects(request, limit, globalTokens) {
  if (limit === null || limit === undefined) {
    throw new Error("exec requires --limit <N>");
  }
  const n = Number(limit);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`--limit must be a positive integer, got: ${limit}`);
  }

  const prompt = [
    `コードレビューを実施するにあたり、以下の指示から最大${n}個の独立した観点を作成してください。`,
    `各観点は1行で簡潔に記述し、番号や箇条書き記号は付けないでください。`,
    `余計な説明は不要です。`,
    ``,
    `指示: ${request}`,
  ].join("\n");

  const output = await api.runPi([...globalTokens, "-p", prompt]);

  const aspects = output
    .split("\n")
    .map((line) => line.replace(/^[-*\d.)\s]+/, "").trim())
    .filter((line) => line.length > 0)
    .slice(0, n);

  if (aspects.length === 0) {
    // Fallback to the original request if the model returns nothing usable
    aspects.push(request);
  }

  return aspects;
}

async function runOrchestrate(messages, globalTokens) {
  if (!messages || messages.length === 0) {
    throw new Error("orchestrate requires at least one review message");
  }

  const reviewResults = await Promise.all(
    messages.map(async (msg, idx) => {
      const output = await api.runPi([...globalTokens, "-p", msg]);
      return { index: idx + 1, message: msg, output: output.trim() };
    })
  );

  const sections = reviewResults.map(
    (r) => [
      `<review index="${r.index}">`,
      `  <aspect>${escapeXml(r.message)}</aspect>`,
      `  <findings>${escapeXml(r.output)}</findings>`,
      `</review>`,
    ].join("\n")
  ).join("\n\n");

  const factCheckPrompt = [
    `以下は、複数の独立した観点から実施したコードレビューの結果です。`,
    `各観点のレビュー内容が正確であるか、コードベースと照らしてファクトチェックし、`,
    `誤り・過不足・矛盾があれば指摘してください。`,
    `その上で、重要な指摘を整理した統合レポートを作成してください。`,
    ``,
    `<reviews>`,
    sections,
    `</reviews>`,
    ``,
    `回答は日本語でお願いします。`,
  ].join("\n");

  const report = await api.runPi([...globalTokens, "-p", factCheckPrompt]);
  return report.trim();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
async function main() {
  const argv = process.argv.slice(2);

  if (argv.length === 0 || argv.includes("-h") || argv.includes("--help")) {
    showHelp();
    process.exit(0);
  }

  let parsed;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${err.message}`);
    showHelp();
    process.exit(1);
  }

  const { globalTokens, subcommand, limit, messages } = parsed;

  if (!subcommand) {
    console.error("Error: subcommand is required");
    showHelp();
    process.exit(1);
  }

  try {
    if (subcommand === "exec") {
      const request = messages.join(" ").trim();
      if (!request) {
        throw new Error("exec requires a review message");
      }
      const aspects = await generateAspects(request, limit, globalTokens);
      const report = await runOrchestrate(aspects, globalTokens);
      console.log(report);
    } else if (subcommand === "orchestrate") {
      const report = await runOrchestrate(messages, globalTokens);
      console.log(report);
    } else {
      throw new Error(`Unknown subcommand: ${subcommand}`);
    }
  } catch (err) {
    console.error(`Error: ${err.message}`);
    if (err.stderr) {
      console.error(err.stderr);
    }
    process.exit(1);
  }
}

api.parseArgs = parseArgs;
api.generateAspects = generateAspects;
api.runOrchestrate = runOrchestrate;
api.runPi = runPi;

module.exports = api;

if (require.main === module) {
  main();
}
