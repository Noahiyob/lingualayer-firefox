import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/player-controller.js", "utf8"), context);
const player = context.LLPlayerController;

const cues = [
  { id: "c0", startMs: 1000, endMs: 1900 },
  { id: "c1", startMs: 3000, endMs: 3900 },
  { id: "c2", startMs: 5000, endMs: 5900 }
];

test("A, S and D resolve previous, exact current and next cue starts", () => {
  assert.equal(player.cueIndexForAction(cues, 1, 3200, "previous-cue"), 0);
  assert.equal(player.cueIndexForAction(cues, 1, 3200, "repeat-cue"), 1);
  assert.equal(player.cueIndexForAction(cues, 1, 3200, "next-cue"), 2);
});

test("unknown active index first resolves the cue nearest current time", () => {
  assert.equal(player.nearestCueIndex(cues, 4300), 2);
  assert.equal(player.cueIndexForAction(cues, -1, 4300, "repeat-cue"), 2);
  assert.equal(player.cueIndexForAction(cues, -1, 2800, "previous-cue"), 0);
});

test("preferred seek changes a real fake player and returns confirmation", () => {
  const calls = [];
  const fakePlayer = {
    seekTo(seconds, allowSeekAhead) {
      calls.push([seconds, allowSeekAhead]);
    }
  };
  const result = player.handleSeekRequest({
    requestId: "bridge-1",
    seekRequestId: "seek-1",
    seconds: 3
  }, fakePlayer, { currentTime: 0 });
  assert.deepEqual(calls, [[3, true]]);
  assert.deepEqual(JSON.parse(JSON.stringify(result)), {
    requestId: "bridge-1",
    seekRequestId: "seek-1",
    ok: true,
    status: "success",
    method: "player-api",
    errorCode: "",
    targetMs: 3000
  });
});

test("HTMLVideoElement fallback changes currentTime when page API is unavailable", () => {
  const fakeVideo = { currentTime: 0 };
  const result = player.handleSeekRequest({
    requestId: "bridge-2",
    seconds: 5.25
  }, null, fakeVideo);
  assert.equal(fakeVideo.currentTime, 5.25);
  assert.equal(result.ok, true);
  assert.equal(result.method, "html-video");
  assert.equal(result.targetMs, 5250);
});

test("seek errors are explicit and retain request identity", () => {
  const result = player.handleSeekRequest({
    requestId: "bridge-3",
    seekRequestId: "seek-3",
    seconds: "not-a-number"
  }, null, null);
  assert.equal(result.ok, false);
  assert.equal(result.status, "failed");
  assert.equal(result.errorCode, "SEEK_INVALID_TARGET");
  assert.equal(result.seekRequestId, "seek-3");
});

test("overlay controller mounts AP and captions relative to the player and cleans up", () => {
  const classes = new Set();
  const anchor = {
    children: [],
    classList: {
      add: (value) => classes.add(value),
      remove: (value) => classes.delete(value)
    },
    append(host) {
      host.parentNode = this;
      this.children.push(host);
    }
  };
  const host = {
    parentNode: null,
    remove() {
      this.parentNode = null;
    },
    parts: ["dual-caption-overlay", "auto-pause"]
  };
  const controller = new player.PlayerOverlayController();
  assert.equal(controller.mount(anchor, host), true);
  assert.equal(host.parentNode, anchor);
  assert.equal(classes.has("lingualayer-player-anchor"), true);
  assert.deepEqual(host.parts, ["dual-caption-overlay", "auto-pause"]);
  controller.unmount();
  assert.equal(host.parentNode, null);
  assert.equal(classes.size, 0);
});

test("media bounds remain player-relative when the page scroll position changes", () => {
  let scrollOffset = 400;
  const anchor = {
    getBoundingClientRect: () => ({
      left: 20,
      top: 100 - scrollOffset,
      width: 1000,
      height: 700
    })
  };
  const media = {
    getBoundingClientRect: () => ({
      left: 40,
      top: 140 - scrollOffset,
      width: 960,
      height: 540
    })
  };
  const before = player.relativeMediaRect(anchor, media);
  scrollOffset = 650;
  const after = player.relativeMediaRect(anchor, media);
  assert.deepEqual(JSON.parse(JSON.stringify(before)), {
    left: 20,
    top: 40,
    width: 960,
    height: 540
  });
  assert.deepEqual(
    JSON.parse(JSON.stringify(after)),
    JSON.parse(JSON.stringify(before))
  );
});
