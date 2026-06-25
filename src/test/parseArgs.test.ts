"use strict";

import test from "node:test";
import assert from "node:assert";
import { parseArgs } from "../pi-review";

test("global options before subcommand", () => {
  const parsed = parseArgs([
    "--provider", "openai",
    "--model", "gpt-4o",
    "exec",
    "--limit", "3",
    "review this code",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.equal(parsed.subcommand, "exec");
  assert.equal(parsed.limit, "3");
  assert.deepEqual(parsed.messages, ["review this code"]);
  assert.deepEqual(parsed.globalTokens, ["--provider", "openai", "--model", "gpt-4o"]);
});

test("global options after subcommand", () => {
  const parsed = parseArgs([
    "exec",
    "--limit", "2",
    "--provider", "openai",
    "review this",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.deepEqual(parsed.globalTokens, ["--provider", "openai"]);
  assert.equal(parsed.limit, "2");
  assert.deepEqual(parsed.messages, ["review this"]);
});

test("--session is mapped to --fork", () => {
  const parsed = parseArgs([
    "--session", "abc-123",
    "orchestrate",
    "aspect one",
    "aspect two",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.deepEqual(parsed.globalTokens, ["--fork", "abc-123"]);
  assert.deepEqual(parsed.messages, ["aspect one", "aspect two"]);
});

test("--session-id is mapped to --fork", () => {
  const parsed = parseArgs([
    "exec",
    "--session-id", "xyz",
    "--limit", "1",
    "review",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.deepEqual(parsed.globalTokens, ["--fork", "xyz"]);
  assert.equal(parsed.limit, "1");
});

test("orchestrate with multiple messages", () => {
  const parsed = parseArgs([
    "orchestrate",
    "check security",
    "check performance",
    "check style",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.deepEqual(parsed.messages, [
    "check security",
    "check performance",
    "check style",
  ]);
});

test("--limit before subcommand is accepted for exec", () => {
  const parsed = parseArgs([
    "--limit", "4",
    "exec",
    "review",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.equal(parsed.subcommand, "exec");
  assert.equal(parsed.limit, "4");
});

test("--limit with orchestrate is rejected", () => {
  assert.throws(() => parseArgs([
    "--limit", "2",
    "orchestrate",
    "a", "b",
  ]), /exec subcommand/);
});

test("inline valued option works", () => {
  const parsed = parseArgs([
    "--provider=openai",
    "exec",
    "--limit", "1",
    "review",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.deepEqual(parsed.globalTokens, ["--provider", "openai"]);
});

test("valued option cannot swallow another flag as its value", () => {
  assert.throws(() => parseArgs([
    "--provider",
    "--model", "openai",
    "exec",
    "--limit", "1",
    "review",
  ]), /Missing value for option --provider/);
});

test("unknown subcommand is rejected", () => {
  assert.throws(() => parseArgs(["foo"]), /Unknown subcommand/);
});

test("messages can start with - after -- separator", () => {
  const parsed = parseArgs([
    "orchestrate",
    "--",
    "-unusual message",
    "--another",
  ]);
  assert.equal(parsed.kind, "args");
  if (parsed.kind !== "args") return;
  assert.deepEqual(parsed.messages, ["-unusual message", "--another"]);
});
