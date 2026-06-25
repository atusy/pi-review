"use strict";

const test = require("node:test");
const assert = require("node:assert");
const piReview = require("../bin/pi-review.js");

const originalRunPi = piReview.runPi;

test("generateAspects parses model output", async () => {
  piReview.runPi = async (args) => {
    return "1. セキュリティ\n2. パフォーマンス\n3. 可読性\n";
  };
  try {
    const aspects = await piReview.generateAspects("review", 3, []);
    assert.deepEqual(aspects, ["セキュリティ", "パフォーマンス", "可読性"]);
  } finally {
    piReview.runPi = originalRunPi;
  }
});

test("generateAspects truncates to limit", async () => {
  piReview.runPi = async (args) => {
    return "A\nB\nC\nD\nE\n";
  };
  try {
    const aspects = await piReview.generateAspects("review", 2, []);
    assert.deepEqual(aspects, ["A", "B"]);
  } finally {
    piReview.runPi = originalRunPi;
  }
});

test("runOrchestrate runs parallel reviews and fact-check", async () => {
  const calls = [];
  piReview.runPi = async (args) => {
    const prompt = args[args.length - 1];
    calls.push(prompt);
    if (prompt.includes('<review index="1">')) return "統合レポート";
    if (prompt === "aspect one") return "finding one";
    if (prompt === "aspect two") return "finding two";
    return "";
  };
  try {
    const report = await piReview.runOrchestrate(["aspect one", "aspect two"], []);
    assert.equal(report, "統合レポート");
    assert.equal(calls.length, 3); // 2 reviews + 1 fact-check
  } finally {
    piReview.runPi = originalRunPi;
  }
});
