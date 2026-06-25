"use strict";

import test from "node:test";
import assert from "node:assert";
import api from "../pi-review";

const originalRunPi = api.runPi;

test("generatePrompts parses JSON array", async () => {
  api.runPi = async () => {
    return '["Review security", "Review performance", "3D secure auth"]\n';
  };
  try {
    const prompts = await api.generatePrompts("review", "3", []);
    assert.deepEqual(prompts, ["Review security", "Review performance", "3D secure auth"]);
  } finally {
    api.runPi = originalRunPi;
  }
});

test("generatePrompts truncates to limit", async () => {
  api.runPi = async () => {
    return '["A", "B", "C", "D", "E"]\n';
  };
  try {
    const prompts = await api.generatePrompts("review", "2", []);
    assert.deepEqual(prompts, ["A", "B"]);
  } finally {
    api.runPi = originalRunPi;
  }
});

test("generatePrompts retries on invalid JSON", async () => {
  let calls = 0;
  api.runPi = async () => {
    calls++;
    return calls < 3 ? "invalid json" : '["valid prompt"]';
  };
  try {
    const prompts = await api.generatePrompts("review", "2", []);
    assert.deepEqual(prompts, ["valid prompt"]);
    assert.equal(calls, 3);
  } finally {
    api.runPi = originalRunPi;
  }
});

test("generatePrompts falls back to original request after exhausting retries", async () => {
  api.runPi = async () => {
    return "still invalid";
  };
  try {
    const prompts = await api.generatePrompts("original request", "2", []);
    assert.deepEqual(prompts, ["original request"]);
  } finally {
    api.runPi = originalRunPi;
  }
});

test("runOrchestrate runs parallel reviews and fact-check", async () => {
  const calls: string[] = [];
  api.runPi = async (args: string[]) => {
    const prompt = args[args.length - 1];
    calls.push(prompt);
    if (prompt.includes('<review index="1">')) return "Consolidated report";
    if (prompt === "aspect one") return "finding one";
    if (prompt === "aspect two") return "finding two";
    return "";
  };
  try {
    const report = await api.runOrchestrate(["aspect one", "aspect two"], []);
    assert.equal(report, "Consolidated report");
    assert.equal(calls.length, 3); // 2 reviews + 1 fact-check
  } finally {
    api.runPi = originalRunPi;
  }
});
