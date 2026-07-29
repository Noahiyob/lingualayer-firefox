import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";
import { DOMParser } from "@xmldom/xmldom";

const context = vm.createContext({ URL, globalThis: {}, DOMParser });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/parsers.js", "utf8"), context);
vm.runInContext(await readFile("src/lib/platform.js", "utf8"), context);
vm.runInContext(await readFile("src/lib/adapters.js", "utf8"), context);

const {
  YouTubeAdapter,
  NetflixAdapter,
  GenericHtml5VideoAdapter,
  LocalMediaAdapter,
  TextWebsiteReaderAdapter
} = context.LLAdapters;

function video({ width, height, readyState = 4, tracks = [] }) {
  return {
    isConnected: true,
    disablePictureInPicture: false,
    readyState,
    textTracks: tracks,
    getBoundingClientRect: () => ({ width, height })
  };
}

test("YouTube and Netflix adapters only claim their normal watch routes", () => {
  assert.equal(new YouTubeAdapter().supports(
    "https://www.youtube.com/watch?v=video"
  ), true);
  assert.equal(new YouTubeAdapter().supports(
    "https://www.youtube.com/shorts/video"
  ), false);
  assert.equal(new NetflixAdapter().supports(
    "https://www.netflix.com/watch/81234567"
  ), true);
  assert.equal(new NetflixAdapter().supports(
    "https://www.netflix.com/browse"
  ), false);
});

test("generic HTML5 adapter selects the primary visible video and reads native cues", () => {
  const small = video({ width: 240, height: 135 });
  const track = {
    language: "de",
    label: "Deutsch",
    kind: "subtitles",
    mode: "showing",
    cues: [{
      startTime: 1,
      endTime: 2.5,
      text: "Hallo"
    }]
  };
  const large = video({ width: 960, height: 540, tracks: [track] });
  const document = {
    querySelectorAll: () => [small, large]
  };
  const adapter = new GenericHtml5VideoAdapter();
  assert.equal(adapter.primaryVideo(document), large);
  const tracks = adapter.tracks(large, "page");
  assert.equal(tracks.length, 1);
  assert.equal(tracks[0].language, "de");
  assert.equal(tracks[0].platform, "generic-html5");
  const cues = adapter.capture(large, 0);
  assert.equal(cues.length, 1);
  assert.equal(cues[0].startMs, 1000);
  assert.equal(cues[0].endMs, 2500);
  assert.equal(cues[0].originalText, "Hallo");
});

test("Netflix adapter separates CC, forced narratives and active audio language", () => {
  const fakeVideo = video({
    width: 1280,
    height: 720,
    tracks: [
      { language: "en", label: "English CC", kind: "captions" },
      { language: "de", label: "Deutsch forced", kind: "subtitles" }
    ]
  });
  fakeVideo.audioTracks = [
    { language: "en", label: "English", enabled: false },
    { language: "de", label: "Deutsch", enabled: true }
  ];
  const adapter = new NetflixAdapter();
  const tracks = adapter.tracks(fakeVideo, "episode");
  assert.equal(tracks[0].kind, "cc");
  assert.equal(tracks[1].kind, "forced");
  assert.equal(adapter.audioTracks(fakeVideo)[1].enabled, true);
  assert.equal(adapter.audioTracks(fakeVideo)[1].language, "de");
});

test("local media adapter validates video metadata and parses uploaded VTT/TTML", () => {
  const adapter = new LocalMediaAdapter(context.LLParsers);
  const media = adapter.media({
    name: "lesson.mp4",
    size: 42,
    lastModified: 7,
    type: "video/mp4"
  });
  assert.match(media.id, /^local:lesson\.mp4:/);
  assert.equal(adapter.media({
    name: "lesson.webm",
    size: 42,
    lastModified: 7,
    type: ""
  }).name, "lesson.webm");
  assert.throws(() => adapter.media({
    name: "notes.txt",
    size: 2,
    lastModified: 1,
    type: "text/plain"
  }), /LOCAL_VIDEO_INVALID/);
  const vtt = adapter.subtitles(
    "WEBVTT\n\n00:00:01.000 --> 00:00:02.000\nHello",
    "source.vtt"
  );
  assert.equal(vtt[0].text, "Hello");
  const ttml = adapter.subtitles(
    "<tt xmlns='http://www.w3.org/ns/ttml'><body><p begin='1s' end='2s'>Hi</p></body></tt>",
    "source.ttml"
  );
  assert.equal(ttml[0].text, "Hi");
});

test("reader adapter imports only explicit selection and creates clickable word tokens", () => {
  const adapter = new TextWebsiteReaderAdapter();
  const imported = adapter.importSelection({
    toString: () => "  A selected\nsentence. "
  });
  assert.equal(imported, "A selected sentence.");
  const tokens = adapter.tokens(imported);
  assert.equal(tokens.filter((token) => token.word).length, 3);
  assert.equal(tokens.find((token) => token.value === "selected").word, true);
});
