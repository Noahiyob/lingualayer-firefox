import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ URL, globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/core.js", "utf8"), context);
const { transitionCaptions } = context.LLCore;

const ready = () => ({
  enabled: true,
  ccEnabled: true,
  cueCount: 120,
  trackId: "en-human",
  fetchFailed: false,
  overlayVisible: true,
  nativeHidden: true
});

test("CC off hides LinguaLayer and restores native captions without deleting cues", () => {
  const result = transitionCaptions(ready(), { type: "CC_CHANGED", enabled: false });
  assert.equal(result.state.overlayVisible, false);
  assert.equal(result.state.nativeHidden, false);
  assert.equal(result.state.cueCount, 120);
  assert.equal(result.shouldFetch, false);
});

test("CC reactivation reuses cues without a fetch", () => {
  const off = transitionCaptions(ready(), { type: "CC_CHANGED", enabled: false }).state;
  const on = transitionCaptions(off, { type: "CC_CHANGED", enabled: true });
  assert.equal(on.state.overlayVisible, true);
  assert.equal(on.state.nativeHidden, true);
  assert.equal(on.state.cueCount, 120);
  assert.equal(on.shouldFetch, false);
});

test("native YouTube track change becomes selected and triggers exactly one fetch", () => {
  const changed = transitionCaptions(ready(), {
    type: "TRACK_CHANGED", trackId: "de-human", ccEnabled: true
  });
  assert.equal(changed.state.trackId, "de-human");
  assert.equal(changed.shouldFetch, true);
  const repeated = transitionCaptions(changed.state, {
    type: "TRACK_CHANGED", trackId: "de-human", ccEnabled: true
  });
  assert.equal(repeated.shouldFetch, false);
});

test("load failure always restores native captions", () => {
  const failed = transitionCaptions(ready(), { type: "FETCH_FAILED" });
  assert.equal(failed.state.cueCount, 0);
  assert.equal(failed.state.overlayVisible, false);
  assert.equal(failed.state.nativeHidden, false);
  assert.equal(failed.state.fetchFailed, true);
});
