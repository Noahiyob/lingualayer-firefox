import { readFile, readdir } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const src = new URL("../src/", import.meta.url);
const required = ["manifest.json", "main-adapter.js", "content.js", "background.js"];
for (const file of required) {
  await readFile(new URL(file, src));
}
const manifest = JSON.parse(await readFile(new URL("manifest.json", src), "utf8"));
if (manifest.manifest_version !== 3) {
  throw new Error("Manifest must be MV3");
}
const worlds = manifest.content_scripts.map((entry) => entry.world || "ISOLATED");
if (!worlds.includes("MAIN") || !worlds.includes("ISOLATED")) {
  throw new Error("Both MAIN and ISOLATED content scripts are required");
}
const forbidden = [
  /language-reactor/i,
  /console\.(?:log|debug|info|warn|error)/,
  /innerHTML\s*=/,
  /insertAdjacentHTML/,
  /captionTracks.*console/
];
async function files(dir) {
  const result = [];
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      result.push(...await files(path));
    } else if (/\.(?:js|html|css|json)$/.test(path)) {
      result.push(path);
    }
  }
  return result;
}
for (const file of await files(fileURLToPath(new URL("src", root)))) {
  const text = await readFile(file, "utf8");
  for (const rule of forbidden) {
    if (rule.test(text)) {
      throw new Error(`Forbidden pattern ${rule} in ${file}`);
    }
  }
}
process.stdout.write("Structural and privacy checks passed.\n");
