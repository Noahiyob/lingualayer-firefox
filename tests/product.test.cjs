const test = require("node:test");
const assert = require("node:assert/strict");
const product = require("../src/lib/product.js");

test("tokenization preserves exact text ranges", () => {
  const tokens = product.tokenize("Hello, world!");
  assert.equal(tokens.map((token) => token.surface).join(""), "Hello, world!");
  assert.equal(tokens[0].isWord, true);
  assert.equal(tokens[1].isWord, false);
});

test("SM-2 schedules success and lapse", () => {
  const now = 1000;
  const first = product.scheduleReview(product.initialReview(now), 5, now);
  assert.equal(first.repetitions, 1);
  assert.equal(first.intervalDays, 1);
  const lapse = product.scheduleReview(first, 1, now + 1000);
  assert.equal(lapse.repetitions, 0);
});

test("saved items are normalized and bounded", () => {
  const item = product.createSavedItem({
    id: "x",
    type: "word",
    content: " hola ",
    tags: ["new", "new"],
    startMs: -5
  });
  assert.equal(item.content, "hola");
  assert.deepEqual(item.tags, ["new"]);
  assert.equal(item.startMs, 0);
});
