# pi-review

`pi-review` is a small Node CLI wrapper around [`pi-coding-agent`](https://www.npmjs.com/package/@earendil-works/pi-coding-agent) for multi-aspect code reviews.

## Install

```bash
npm install -g pi-review
```

Make sure `pi-coding-agent` (or the `pi` command) is available.

## Usage

```bash
pi-review [global-options] <subcommand> [args]
```

All `pi-coding-agent` CLI options are accepted and forwarded to every underlying invocation, so `pi-review` is a superset of `pi` for the supported subcommands.

### `exec`

```bash
pi-review exec --limit <N> <msg>
```

Generates up to `N` independent review aspects for `<msg>` and then runs `orchestrate` internally.

Example:

```bash
pi-review exec --limit 3 "Review this repository for bugs and security issues"
```

### `orchestrate`

```bash
pi-review orchestrate <msg1> [<msg2> ... <msgN>]
```

Runs `N` independent `pi-coding-agent` reviews in parallel, fact-checks the results, and emits a consolidated report.

Example:

```bash
pi-review orchestrate \
  "Check for SQL injection and XSS risks" \
  "Check for memory leaks and performance bottlenecks" \
  "Check code readability and naming conventions"
```

### Session handling

`--session <id>` and `--session-id <id>` are treated specially: they are converted to `--fork <id>` so each review spawns a fresh session branched from the given session.

### Global options

Global options can be placed before or after the subcommand:

```bash
pi-review --provider openai --model gpt-4o exec --limit 2 "Review error handling"
```

## How it works

1. `exec` asks `pi-coding-agent` to produce up to `N` concise review aspects.
2. `orchestrate` spawns one `pi-coding-agent` process per aspect in parallel.
3. A final `pi-coding-agent` process fact-checks the independent findings and writes an integrated report.

## Environment variables

- `PI_REVIEW_PI_BIN`: override the path to the `pi-coding-agent` executable (default: resolved from the installed package, or `pi` on PATH)
- `PI_REVIEW_TIMEOUT_MS`: per-child timeout in milliseconds (default: no timeout)

## Development

```bash
npm install
npm test        # builds TypeScript and runs the test suite
npm run build   # compile src/ to dist/
```

The source is written in TypeScript under `src/` and compiled to CommonJS in `dist/`.
