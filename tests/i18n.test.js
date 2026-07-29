import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

const context = vm.createContext({ globalThis: {} });
context.globalThis = context;
vm.runInContext(await readFile("src/lib/i18n.js", "utf8"), context);

test("German and English UI messages are both concrete and locale fallback is safe", () => {
  const i18n = context.LLI18n;
  assert.equal(i18n.get("localMedia", "de"), "Lokale Medien");
  assert.equal(i18n.get("localMedia", "en"), "Local media");
  assert.equal(i18n.get("translationUnavailable", "en"),
    "Translation unavailable");
  assert.equal(i18n.locale("fr"), "de");
});
