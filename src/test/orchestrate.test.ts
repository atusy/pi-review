"use strict";

import test from "node:test";
import assert from "node:assert";
import api from "../pi-review";

const originalRunPi = api.runPi;

test("generateAspects parses model output", async () => {
  api.runPi = async () => {
    return "1. Security\n2. Performance\n3. 3D secure auth\n";
  };
  try {
    const aspects = await api.generateAspects("review", "3", []);
    assert.deepEqual(aspects, ["Security", "Performance", "3D secure auth"]);
  } finally {
    api.runPi = originalRunPi;
  }
});

test("generateAspects truncates to limit", async () => {
  api.runPi = async () => {
    return "A\nB\nC\nD\nE\n";
  };
  try {
    const aspects = await api.generateAspects("review", "2", []);
    assert.deepEqual(aspects, ["A", "B"]);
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
