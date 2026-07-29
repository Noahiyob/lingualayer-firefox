import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/storage.js", "utf8"), context);

test("SM-2 changes real scheduling state for successful and failed reviews", () => {
  const now = 1_000_000;
  const first = context.LLStorage.sm2({ easeFactor: 2.5, repetitions: 0 }, 4, now);
  assert.equal(first.repetitions, 1);
  assert.equal(first.intervalDays, 1);
  const second = context.LLStorage.sm2(first, 4, now);
  assert.equal(second.repetitions, 2);
  assert.equal(second.intervalDays, 6);
  const failed = context.LLStorage.sm2(second, 1, now);
  assert.equal(failed.repetitions, 0);
  assert.equal(failed.intervalDays, 1);
  assert.ok(failed.easeFactor >= 1.3);
});
