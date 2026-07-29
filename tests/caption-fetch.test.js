import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ URL, globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/caption-fetch.js", "utf8"), context);
const captions = context.LLCaptionFetch;

test("tlang URL preserves signed source parameters and adds WEB context", () => {
  const base = "https://www.youtube.com/api/timedtext?v=video&lang=de&sig=signed&pot=proof";
  const result = new URL(captions.buildYouTubeCaptionUrl(base, { tlang: "en" }));
  assert.equal(result.searchParams.get("v"), "video");
  assert.equal(result.searchParams.get("lang"), "de");
  assert.equal(result.searchParams.get("sig"), "signed");
  assert.equal(result.searchParams.get("pot"), "proof");
  assert.equal(result.searchParams.get("fmt"), "json3");
  assert.equal(result.searchParams.get("tlang"), "en");
  assert.equal(result.searchParams.get("c"), "WEB");
});

test("a proof value is only added explicitly to an otherwise valid caption URL", () => {
  const base = "https://www.youtube.com/api/timedtext?v=video&lang=de";
  const withProof = new URL(captions.buildYouTubeCaptionUrl(base, {
    tlang: "en",
    proof: "transient-proof"
  }));
  const withoutProof = new URL(captions.buildYouTubeCaptionUrl(base, {
    tlang: "en"
  }));
  assert.equal(withProof.searchParams.has("pot"), true);
  assert.equal(withoutProof.searchParams.has("pot"), false);
  assert.equal(captions.proofFromUrl(withProof.href), "transient-proof");
});

test("caption URL validation rejects non-YouTube hosts and non-timedtext paths", () => {
  for (const value of [
    "https://example.com/api/timedtext?v=x",
    "http://www.youtube.com/api/timedtext?v=x",
    "https://www.youtube.com/watch?v=x"
  ]) {
    assert.equal(captions.isAllowedYouTubeCaptionUrl(value), false);
    assert.throws(() => captions.buildYouTubeCaptionUrl(value), /URL_REJECTED/);
  }
});

test("HTTP, empty-body and size failures remain distinct", () => {
  assert.equal(captions.classifyHttpStatus(403), "HTTP_403");
  assert.equal(captions.classifyHttpStatus(429), "HTTP_429");
  assert.equal(captions.classifyHttpStatus(500), "HTTP_OTHER");
  assert.deepEqual(
    JSON.parse(JSON.stringify(captions.validateCaptionBody(""))),
    { ok: false, errorCode: "EMPTY_BODY", bodyBytes: 0 }
  );
  const tooLarge = captions.validateCaptionBody("x", captions.MAX_CAPTION_BYTES + 1);
  assert.equal(tooLarge.ok, false);
  assert.equal(tooLarge.errorCode, "RESPONSE_TOO_LARGE");
});
