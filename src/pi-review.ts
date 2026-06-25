#!/usr/bin/env node
"use strict";

import { spawn } from "child_process";
import * as path from "path";
import { createRequire } from "module";

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------
type RunPi = (extraArgs: string[], stdinText?: string) => Promise<string>;
type GeneratePrompts = (request: string, limit: string | null, globalTokens: string[]) => Promise<string[]>;
type RunOrchestrate = (messages: string[], globalTokens: string[]) => Promise<string>;
type ParseArgs = (argv: string[]) => ParseResult;

type ParseResult =
  | { kind: "help"; subcommand: string | null }
  | {
      kind: "args";
      globalTokens: string[];
      subcommand: string;
      limit: string | null;
      messages: string[];
    };

interface ReviewResult {
  index: number;
  message: string;
  output: string;
}

interface Api {
  parseArgs: ParseArgs;
  generatePrompts: GeneratePrompts;
  runOrchestrate: RunOrchestrate;
  runPi: RunPi;
}

// Shared API object so internal calls can be stubbed in tests.
let api: Api;

// ---------------------------------------------------------------------------
// Option sets (based on pi-coding-agent CLI)
// ---------------------------------------------------------------------------
const PI_BOOLEAN_OPTIONS: ReadonlySet<string> = new Set([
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

const PI_VALUED_OPTIONS: ReadonlySet<string> = new Set([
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

const PI_REVIEW_VALUED_OPTIONS: ReadonlySet<string> = new Set(["--limit", "--session-id"]);

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------
function escapeXml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function isValuedPiOption(name: string): boolean {
  return PI_VALUED_OPTIONS.has(name) || PI_REVIEW_VALUED_OPTIONS.has(name);
}

function isBooleanPiOption(name: string): boolean {
  return PI_BOOLEAN_OPTIONS.has(name);
}

function hasPiBin(value: unknown): value is { bin: { pi: string } } {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Record<string, unknown>).bin === "object" &&
    (value as Record<string, unknown>).bin !== null &&
    typeof ((value as Record<string, unknown>).bin as Record<string, unknown>).pi === "string"
  );
}

function findPiBin(): string {
  if (process.env.PI_REVIEW_PI_BIN) {
    return process.env.PI_REVIEW_PI_BIN;
  }

  try {
    const req = createRequire(__filename);
    const pkgPath = req.resolve("@earendil-works/pi-coding-agent/package.json");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const pkg = req(pkgPath);
    if (hasPiBin(pkg)) {
      return path.resolve(path.dirname(pkgPath), pkg.bin.pi);
    }
  } catch {
    // fall through
  }

  return "pi";
}

function getPiCommand(): { cmd: string; baseArgs: string[] } {
  const bin = findPiBin();
  const ext = path.extname(bin).toLowerCase();
  if (ext === ".js" || ext === ".mjs" || ext === ".cjs") {
    return { cmd: process.execPath, baseArgs: [bin] };
  }
  return { cmd: bin, baseArgs: [] };
}

class PiProcessError extends Error {
  stdout: string;
  stderr: string;
  code: number | null;

  constructor(message: string, stdout: string, stderr: string, code: number | null) {
    super(message);
    this.stdout = stdout;
    this.stderr = stderr;
    this.code = code;
  }
}

interface RunPiOptions {
  timeoutMs?: number;
}

function runPi(extraArgs: string[], stdinText?: string, options: RunPiOptions = {}): Promise<string> {
  const { cmd, baseArgs } = getPiCommand();
  const args = [...baseArgs, ...extraArgs];

  const configuredTimeout = process.env.PI_REVIEW_TIMEOUT_MS
    ? Number(process.env.PI_REVIEW_TIMEOUT_MS)
    : undefined;
  const timeoutMs = options.timeoutMs ?? configuredTimeout ?? 0;

  const abortController = timeoutMs > 0 ? new AbortController() : undefined;
  const timeoutId = abortController ? setTimeout(() => abortController.abort(), timeoutMs) : undefined;

  return new Promise((resolve, reject) => {
    const proc = spawn(cmd, args, {
      stdio: ["pipe", "pipe", "pipe"],
      signal: abortController?.signal,
      env: {
        ...process.env,
        PI_SKIP_VERSION_CHECK: process.env.PI_SKIP_VERSION_CHECK || "1",
      },
    });

    let stdout = "";
    let stderr = "";

    function cleanup(): void {
      if (timeoutId) clearTimeout(timeoutId);
    }

    function fail(err: Error): void {
      cleanup();
      reject(err);
    }

    proc.stdout.setEncoding("utf8");
    proc.stderr.setEncoding("utf8");
    proc.stdout.on("data", (chunk: string) => { stdout += chunk; });
    proc.stderr.on("data", (chunk: string) => { stderr += chunk; });
    proc.stdout.on("error", fail);
    proc.stderr.on("error", fail);
    proc.stdin.on("error", fail);

    try {
      if (stdinText !== undefined && stdinText !== null) {
        proc.stdin.write(stdinText);
      }
      proc.stdin.end();
    } catch (err) {
      fail(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    proc.on("error", (err: Error) => {
      if (err.name === "AbortError") {
        fail(new Error(`pi-coding-agent timed out after ${timeoutMs}ms`));
      } else {
        fail(new Error(`Failed to spawn pi-coding-agent (${cmd} ${args.join(" ")}): ${err.message}`));
      }
    });

    proc.on("close", (code: number | null) => {
      cleanup();
      if (code !== 0) {
        reject(new PiProcessError(`pi-coding-agent exited with code ${code}`, stdout, stderr, code));
      } else {
        resolve(stdout);
      }
    });
  });
}

function showHelp(): void {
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

function showSubcommandHelp(subcommand: string): void {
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
type ParsedOption =
  | { name: string; value: string; consumedNext: boolean; hasValue: true }
  | { name: string; value: undefined; consumedNext: false; hasValue: false };

function isHelpFlag(name: string): boolean {
  return name === "-h" || name === "--help";
}

function parseOption(token: string, nextToken: string | undefined): ParsedOption {
  const eq = token.indexOf("=");
  if (eq !== -1) {
    const name = token.slice(0, eq);
    const value = token.slice(eq + 1);
    return { name, value, consumedNext: false, hasValue: true };
  }

  if (isValuedPiOption(token) && nextToken !== undefined && !nextToken.startsWith("-")) {
    return { name: token, value: nextToken, consumedNext: true, hasValue: true };
  }

  return { name: token, value: undefined, consumedNext: false, hasValue: false };
}

interface Expecting {
  name: string;
  target: "global" | "sub";
}

function parseArgs(argv: string[]): ParseResult {
  const globalTokens: string[] = [];
  let subcommand: string | null = null;
  let limit: string | null = null;
  let limitCandidate: string | null = null;
  const messages: string[] = [];

  let i = 0;
  let expecting: Expecting | null = null;

  function pushGlobal(name: string, value: string): void {
    // Map --session / --session-id to --fork
    if (name === "--session" || name === "--session-id") {
      globalTokens.push("--fork", value);
    } else {
      globalTokens.push(name, value);
    }
  }

  function setLimitCandidate(value: string): void {
    limitCandidate = value;
    if (subcommand === "exec") {
      limit = value;
    }
  }

  while (i < argv.length) {
    const tok = argv[i];

    if (expecting) {
      if (tok.startsWith("-")) {
        throw new Error(`Missing value for option ${expecting.name}`);
      }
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

      if (isHelpFlag(parsed.name)) {
        return { kind: "help", subcommand };
      }

      if (parsed.hasValue) {
        if (parsed.name === "--limit") {
          setLimitCandidate(parsed.value);
        } else {
          pushGlobal(parsed.name, parsed.value);
        }
        i += parsed.consumedNext ? 2 : 1;
      } else {
        if (parsed.name === "--limit") {
          expecting = { name: "--limit", target: "sub" };
          i++;
        } else if (isValuedPiOption(parsed.name)) {
          expecting = { name: parsed.name, target: "global" };
          i++;
        } else if (isBooleanPiOption(parsed.name)) {
          globalTokens.push(parsed.name);
          i++;
        } else {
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

    messages.push(tok);
    i++;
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

  if (!subcommand) {
    throw new Error("subcommand is required");
  }

  return { kind: "args", globalTokens, subcommand, limit, messages };
}

// ---------------------------------------------------------------------------
// Core logic
// ---------------------------------------------------------------------------
async function generatePrompts(request: string, limit: string | null, globalTokens: string[]): Promise<string[]> {
  if (limit === null) {
    throw new Error("exec requires --limit <N>");
  }
  const n = Number(limit);
  if (!Number.isInteger(n) || n <= 0) {
    throw new Error(`--limit must be a positive integer, got: ${limit}`);
  }

  const instruction = [
    `You are preparing independent review prompts for a code review.`,
    `Given the request below, produce up to ${n} self-contained review prompts.`,
    `Each prompt must include enough context so that a reviewer can evaluate the codebase without seeing the other prompts.`,
    `Prompts may span multiple lines.`,
    `Output the result as a JSON array of strings, with no markdown, no code fences, and no extra text.`,
    `Example: ["Review error handling in src/index.ts", "Check for unsafe casts in TypeScript files"]`,
    "",
    `Request: ${request}`,
  ].join("\n");

  const maxRetries = 10;
  for (let attempt = 1; attempt <= maxRetries; attempt++) {
    const output = await api.runPi([...globalTokens, "-p", instruction]);
    const parsed = parsePromptArray(output);
    if (parsed) {
      return parsed.slice(0, n);
    }
  }

  // Fallback to the original request if the model never returns valid JSON.
  return [request];
}

function parsePromptArray(output: string): string[] | null {
  // Extract the first JSON array from the output.
  const match = output.match(/\[[\s\S]*?\]/);
  if (!match) {
    return null;
  }

  try {
    const parsed = JSON.parse(match[0]);
    if (!Array.isArray(parsed)) {
      return null;
    }
    const prompts = parsed.filter((item): item is string => typeof item === "string");
    return prompts.length > 0 ? prompts : null;
  } catch {
    return null;
  }
}

async function runOrchestrate(messages: string[], globalTokens: string[]): Promise<string> {
  if (!messages || messages.length === 0) {
    throw new Error("orchestrate requires at least one review message");
  }

  const settled = await Promise.allSettled(
    messages.map(async (msg, idx) => {
      const output = await api.runPi([...globalTokens, "-p", msg]);
      return { index: idx + 1, message: msg, output: output.trim() };
    })
  );

  const reviewResults: ReviewResult[] = [];
  const failures: string[] = [];
  for (const result of settled) {
    if (result.status === "fulfilled") {
      reviewResults.push(result.value);
    } else {
      failures.push(getErrorMessage(result.reason));
    }
  }

  if (failures.length > 0) {
    throw new Error(
      `One or more independent reviews failed:\n${failures.map((f) => ` - ${f}`).join("\n")}`
    );
  }

  const sections = reviewResults.map(
    (r) => [
      `<review index="${r.index}">`,
      `  <aspect>${escapeXml(r.message)}</aspect>`,
      `  <findings>${escapeXml(r.output)}</findings>`,
      `</review>`,
    ].join("\n")
  ).join("\n\n");

  const factCheckPrompt = [
    `Below are the results of code reviews conducted from multiple independent aspects.`,
    `Fact-check each review against the codebase and point out any errors, omissions, or contradictions.`,
    `Then produce a consolidated report that organizes the important findings.`,
    "",
    `<reviews>`,
    sections,
    `</reviews>`,
    "",
    `Please answer in English.`,
  ].join("\n");

  const report = await api.runPi([...globalTokens, "-p", factCheckPrompt]);
  return report.trim();
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------
function getErrorMessage(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

async function main(): Promise<void> {
  const argv = process.argv.slice(2);

  let parsed: ParseResult;
  try {
    parsed = parseArgs(argv);
  } catch (err) {
    console.error(`Error: ${getErrorMessage(err)}`);
    showHelp();
    process.exit(1);
  }

  if (parsed.kind === "help") {
    if (parsed.subcommand) showSubcommandHelp(parsed.subcommand);
    else showHelp();
    process.exit(0);
  }

  const { globalTokens, subcommand, limit, messages } = parsed;

  try {
    if (subcommand === "exec") {
      const request = messages.join(" ").trim();
      if (!request) {
        throw new Error("exec requires a review message");
      }
      const prompts = await generatePrompts(request, limit, globalTokens);
      const report = await runOrchestrate(prompts, globalTokens);
      console.log(report);
    } else if (subcommand === "orchestrate") {
      const report = await runOrchestrate(messages, globalTokens);
      console.log(report);
    } else {
      throw new Error(`Unknown subcommand: ${subcommand}`);
    }
  } catch (err) {
    console.error(`Error: ${getErrorMessage(err)}`);
    if (err instanceof PiProcessError && err.stderr) {
      console.error(err.stderr);
    }
    process.exit(1);
  }
}

api = {
  parseArgs,
  generatePrompts,
  runOrchestrate,
  runPi,
};

export { parseArgs, generatePrompts, runOrchestrate, runPi };
export default api;

if (require.main === module) {
  main();
}
