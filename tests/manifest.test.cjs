const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");

const root = path.join(__dirname, "..");
const manifest = JSON.parse(fs.readFileSync(path.join(root, "src/manifest.json"), "utf8"));

test("manifest is Firefox MV3 with narrow permissions", () => {
  assert.equal(manifest.manifest_version, 3);
  assert.deepEqual(manifest.permissions, ["storage"]);
  assert.equal(manifest.host_permissions.some((value) => value === "<all_urls>"), false);
});

test("content implementation reserves native YouTube shortcuts", () => {
  const content = fs.readFileSync(path.join(root, "src/content/content.js"), "utf8");
  assert.match(content, /\["a", "s", "d", "q"\]/);
  for (const nativeKey of ["t", "f", "k", "c", "j", "l", "m"]) {
    assert.doesNotMatch(content, new RegExp(`key === "${nativeKey}"`));
  }
});

test("page bridge never logs caption text or URLs", () => {
  const bridge = fs.readFileSync(path.join(root, "src/page/page-bridge.js"), "utf8");
  assert.doesNotMatch(bridge, /console\.(?:log|debug|info)\(/);
});
