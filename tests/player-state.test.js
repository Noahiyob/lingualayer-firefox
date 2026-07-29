import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/player-state.js", "utf8"), context);
const { resolveCcState } = context.LLPlayerState;

test("isSubtitlesOn is authoritative even when button and track disagree", () => {
  assert.equal(resolveCcState(false, { vssId: ".en" }, "true"), false);
  assert.equal(resolveCcState(true, null, "false"), true);
});

test("CC fallback uses native button before active track", () => {
  assert.equal(resolveCcState(undefined, { vssId: ".en" }, "false"), false);
  assert.equal(resolveCcState(undefined, null, "true"), true);
  assert.equal(resolveCcState(undefined, { vss_id: "a.en" }, null), true);
  assert.equal(resolveCcState(undefined, null, null), false);
});
