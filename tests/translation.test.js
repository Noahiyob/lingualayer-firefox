import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({
  globalThis: {},
  AbortController,
  setTimeout,
  clearTimeout
});
context.globalThis = context;
vm.runInContext(await readFile("src/lib/translation.js", "utf8"), context);
const { TranslationController } = context.LLTranslation;

const sourceTrack = {
  id: "de-asr",
  platform: "youtube",
  languageCode: "de",
  kind: "asr",
  isTranslatable: true
};
const sourceCues = [
  { id: "s0", sourceTrackId: "de-asr", startMs: 0, endMs: 900, text: "Null" },
  { id: "s1", sourceTrackId: "de-asr", startMs: 1000, endMs: 1900, text: "Eins" },
  { id: "s2", sourceTrackId: "de-asr", startMs: 2000, endMs: 2900, text: "Zwei" },
  { id: "s3", sourceTrackId: "de-asr", startMs: 3000, endMs: 3900, text: "Drei" }
];

function captionResult(texts, diagnostics = {}) {
  return {
    cues: texts.map((text, index) => ({
      id: `t${index}`,
      startMs: sourceCues[index].startMs,
      endMs: sourceCues[index].endMs,
      text
    })),
    diagnostics: {
      fetchStatus: "success",
      mainWorldStatus: "success",
      fallbackStatus: "not-needed",
      httpStatus: 200,
      bodyBytes: 100,
      parseStatus: "success",
      errorCode: "",
      potAvailable: true,
      ...diagnostics
    }
  };
}

function failure(code, diagnostics = {}) {
  const error = new Error(code);
  error.code = code;
  error.diagnostics = {
    fetchStatus: "failed",
    mainWorldStatus: "failed",
    fallbackStatus: "failed",
    httpStatus: code === "HTTP_403" ? 403 : code === "HTTP_429" ? 429 : 0,
    bodyBytes: 0,
    parseStatus: "not-started",
    errorCode: code,
    potAvailable: true,
    ...diagnostics
  };
  return error;
}

function load(controller, overrides = {}) {
  return controller.loadTarget({
    jobKey: overrides.jobKey || "video|de-asr|en",
    mediaId: "video",
    generation: 1,
    sourceTrack,
    sourceCues,
    tracks: [sourceTrack],
    targetLanguage: "en",
    currentTimeMs: 1500,
    ...overrides
  });
}

test("a human target track is loaded before tlang or provider", async () => {
  const calls = [];
  const human = {
    id: "en-human",
    platform: "youtube",
    languageCode: "en",
    kind: "manual",
    isTranslatable: true
  };
  const controller = new TranslationController({
    fetchTrack: async (options) => {
      calls.push(options.mode);
      return captionResult(["Zero", "One", "Two", "Three"]);
    },
    translateCue: async () => {
      throw new Error("provider must not run");
    }
  });
  const result = await load(controller, { tracks: [sourceTrack, human] });
  assert.equal(result.mode, "track");
  assert.equal(result.track.id, "en-human");
  assert.deepEqual(calls, ["track"]);
  assert.equal(result.cues[1].text, "One");
});

test("YouTube tlang success returns a real independent target cue set", async () => {
  const controller = new TranslationController({
    fetchTrack: async (options) => {
      assert.equal(options.track.id, "de-asr");
      assert.equal(options.tlang, "en");
      return captionResult(["Zero", "One", "Two", "Three"]);
    }
  });
  const result = await load(controller);
  assert.equal(result.mode, "tlang");
  assert.notEqual(result.track.id, sourceTrack.id);
  assert.equal(result.track.sourceTrackId, sourceTrack.id);
  assert.equal(result.cues.length, sourceCues.length);
  assert.equal(sourceCues[0].text, "Null");
});

test("tlang HTTP 403 falls back to a bounded provider job without touching source", async () => {
  let active = 0;
  let maximum = 0;
  const controller = new TranslationController({
    fetchTrack: async () => {
      throw failure("HTTP_403");
    },
    translateCue: async ({ text }) => {
      active += 1;
      maximum = Math.max(maximum, active);
      await new Promise((resolve) => setTimeout(resolve, 2));
      active -= 1;
      return { ok: true, translation: `EN:${text}` };
    },
    retryDelayMs: 0
  });
  const original = structuredClone(sourceCues);
  const result = await load(controller);
  assert.equal(result.mode, "provider");
  assert.ok(maximum <= 3);
  assert.equal(result.cues.length, sourceCues.length);
  assert.deepEqual(sourceCues, original);
  assert.deepEqual(
    JSON.parse(JSON.stringify(result.cues.map((cue) => [cue.startMs, cue.endMs]))),
    sourceCues.map((cue) => [cue.startMs, cue.endMs])
  );
  assert.equal(result.errors[0].errorCode, "HTTP_403");
});

test("tlang HTTP 429 still permits a controlled provider fallback", async () => {
  let calls = 0;
  const controller = new TranslationController({
    fetchTrack: async () => {
      throw failure("HTTP_429");
    },
    translateCue: async ({ text }) => {
      calls += 1;
      return { ok: true, translation: `EN:${text}` };
    },
    retryDelayMs: 0
  });
  const result = await load(controller);
  assert.equal(result.mode, "provider");
  assert.equal(calls, sourceCues.length);
  assert.equal(result.errors[0].errorCode, "HTTP_429");
});

for (const code of ["EMPTY_BODY", "INVALID_JSON"]) {
  test(`tlang ${code} falls back to provider`, async () => {
    const controller = new TranslationController({
      fetchTrack: async () => {
        throw failure(code, {
          parseStatus: code === "INVALID_JSON" ? "invalid" : "not-started"
        });
      },
      translateCue: async ({ text }) => ({
        ok: true,
        translation: `EN:${text}`
      }),
      retryDelayMs: 0
    });
    const result = await load(controller);
    assert.equal(result.mode, "provider");
    assert.equal(result.cues.length, 4);
    assert.equal(result.errors[0].errorCode, code);
  });
}

test("all target sources may fail while source data remains intact", async () => {
  const controller = new TranslationController({
    fetchTrack: async () => {
      throw failure("HTTP_403");
    },
    translateCue: async () => ({
      ok: false,
      errorCode: "PROVIDER_UNAVAILABLE"
    }),
    maxAttempts: 1,
    retryDelayMs: 0
  });
  const original = structuredClone(sourceCues);
  await assert.rejects(load(controller), (error) => {
    assert.equal(error.code, "PROVIDER_UNAVAILABLE");
    return true;
  });
  assert.deepEqual(sourceCues, original);
});

test("a target-language selection starts exactly one job for the same key", async () => {
  let calls = 0;
  const controller = new TranslationController({
    fetchTrack: async () => {
      calls += 1;
      await new Promise((resolve) => setTimeout(resolve, 5));
      return captionResult(["Zero", "One", "Two", "Three"]);
    }
  });
  const first = load(controller);
  const repeated = load(controller);
  assert.equal(first, repeated);
  const [left, right] = await Promise.all([first, repeated]);
  assert.equal(calls, 1);
  assert.equal(left, right);
});

test("a fast en to fr switch aborts old English answers", async () => {
  const controller = new TranslationController({
    fetchTrack: async ({ tlang, signal }) => {
      await new Promise((resolve) => setTimeout(resolve, tlang === "en" ? 15 : 1));
      if (signal.aborted) {
        throw failure("ABORTED");
      }
      return captionResult([
        `${tlang}:0`,
        `${tlang}:1`,
        `${tlang}:2`,
        `${tlang}:3`
      ]);
    }
  });
  const english = load(controller, {
    jobKey: "video|de-asr|en",
    targetLanguage: "en"
  });
  const french = load(controller, {
    jobKey: "video|de-asr|fr",
    targetLanguage: "fr"
  });
  await assert.rejects(english, /ABORTED/);
  const result = await french;
  assert.equal(result.track.languageCode, "fr");
  assert.equal(result.cues[0].text, "fr:0");
});

test("provider rate limiting is visible and never creates unbounded requests", async () => {
  let calls = 0;
  const controller = new TranslationController({
    fetchTrack: async () => {
      throw failure("HTTP_403");
    },
    translateCue: async () => {
      calls += 1;
      return { ok: false, errorCode: "PROVIDER_HTTP_429" };
    },
    retryDelayMs: 0
  });
  await assert.rejects(load(controller), (error) => {
    assert.equal(error.code, "PROVIDER_HTTP_429");
    return true;
  });
  assert.ok(calls >= 1 && calls <= 3);
});

test("provider HTTP 403 halts the bounded worker pool", async () => {
  let calls = 0;
  const controller = new TranslationController({
    fetchTrack: async () => {
      throw failure("HTTP_403");
    },
    translateCue: async () => {
      calls += 1;
      return { ok: false, errorCode: "PROVIDER_HTTP_403" };
    },
    retryDelayMs: 0
  });
  await assert.rejects(load(controller), (error) => {
    assert.equal(error.code, "PROVIDER_HTTP_403");
    return true;
  });
  assert.ok(calls >= 1 && calls <= 3);
});

test("a disabled provider stops immediately with a concrete code", async () => {
  let calls = 0;
  const nonTranslatable = { ...sourceTrack, isTranslatable: false };
  const controller = new TranslationController({
    translateCue: async () => {
      calls += 1;
      return { ok: false, errorCode: "PROVIDER_DISABLED" };
    },
    retryDelayMs: 0
  });
  await assert.rejects(load(controller, {
    sourceTrack: nonTranslatable,
    tracks: [nonTranslatable]
  }), (error) => {
    assert.equal(error.code, "PROVIDER_DISABLED");
    return true;
  });
  assert.ok(calls >= 1 && calls <= 3);
});

test("same-language mode creates two roles without claiming machine translation", async () => {
  const controller = new TranslationController();
  const result = await load(controller, {
    jobKey: "video|de-asr|de",
    targetLanguage: "de"
  });
  assert.equal(result.mode, "same-language");
  assert.notEqual(result.track.id, sourceTrack.id);
  assert.equal(result.track.role, "target");
  assert.equal(result.cues[0].text, sourceCues[0].text);
});

test("provider prioritizes current and adjacent cues and uses its cache", async () => {
  const called = [];
  const controller = new TranslationController({
    fetchTrack: async () => {
      throw failure("NO_CUES");
    },
    translateCue: async ({ text }) => {
      called.push(text);
      return { ok: true, translation: `EN:${text}` };
    },
    retryDelayMs: 0
  });
  await load(controller);
  assert.deepEqual(new Set(called.slice(0, 3)), new Set(["Eins", "Zwei", "Null"]));
  const second = await load(controller, { jobKey: "video|de-asr|en|second" });
  assert.equal(second.mode, "provider");
  assert.equal(called.length, sourceCues.length);
});
