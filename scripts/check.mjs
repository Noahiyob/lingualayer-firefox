import { readFile, readdir } from "node:fs/promises";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = new URL("../", import.meta.url);
const src = new URL("../src/", import.meta.url);
const packageJson = JSON.parse(await readFile(new URL("package.json", root), "utf8"));
const expectedDevScripts = {
  dev: "web-ext run --source-dir=src --no-reload",
  "dev:watch": "web-ext run --source-dir=src",
  "dev:debug": "web-ext run --source-dir=src --devtools --no-reload"
};
for (const [name, command] of Object.entries(expectedDevScripts)) {
  if (packageJson.scripts?.[name] !== command) {
    throw new Error(`Unexpected ${name} script`);
  }
}
const required = [
  "manifest.json",
  "minimal/content.js",
  "minimal/page.js",
  "minimal/youtube-parser.js",
  "minimal/storage.js",
  "minimal/ui.js",
  "minimal/youtube.css",
  "netflix/content.js",
  "netflix/core.js",
  "netflix/netflix.css",
  "netflix/page.js",
  "netflix/providers.js",
  "netflix/storage.js"
];
for (const file of required) {
  await readFile(new URL(file, src));
}
const manifest = JSON.parse(await readFile(new URL("manifest.json", src), "utf8"));
if (manifest.manifest_version !== 3) {
  throw new Error("Manifest must be MV3");
}
if (manifest.content_scripts.length !== 3) {
  throw new Error("Runtime requires YouTube plus two Netflix script entries");
}
if (JSON.stringify(manifest.permissions) !== JSON.stringify(["storage"])) {
  throw new Error("Minimal runtime requires only the storage permission");
}
const runtimeEntry = manifest.content_scripts.find((entry) =>
  entry.matches?.includes("https://www.youtube.com/*"));
const expectedScripts = [
  "minimal/youtube-parser.js",
  "minimal/storage.js",
  "minimal/ui.js",
  "minimal/content.js"
];
if (JSON.stringify(runtimeEntry.js) !== JSON.stringify(expectedScripts) ||
  (runtimeEntry.world && runtimeEntry.world !== "ISOLATED")) {
  throw new Error("Manifest must reference only the isolated minimal runtime");
}
if (JSON.stringify(runtimeEntry.css) !==
  JSON.stringify(["minimal/youtube.css"])) {
  throw new Error("Manifest must reference only the minimal YouTube stylesheet");
}
const netflixMain = manifest.content_scripts.find((entry) =>
  entry.world === "MAIN" &&
  entry.matches?.includes("https://www.netflix.com/*"));
if (JSON.stringify(netflixMain?.js) !== JSON.stringify([
  "netflix/core.js",
  "netflix/page.js"
])) {
  throw new Error("Netflix MAIN-world runtime is incomplete");
}
const netflixIsolated = manifest.content_scripts.find((entry) =>
  entry.world === "ISOLATED" &&
  entry.matches?.includes("https://www.netflix.com/*"));
if (JSON.stringify(netflixIsolated?.js) !== JSON.stringify([
  "netflix/core.js",
  "netflix/providers.js",
  "netflix/storage.js",
  "minimal/ui.js",
  "netflix/content.js"
]) || JSON.stringify(netflixIsolated?.css) !== JSON.stringify([
  "minimal/youtube.css",
  "netflix/netflix.css"
])) {
  throw new Error("Netflix isolated runtime is incomplete");
}
const accessible = manifest.web_accessible_resources?.flatMap((entry) =>
  entry.resources || []) || [];
if (!accessible.includes("minimal/page.js") ||
  !accessible.includes("minimal/youtube-parser.js")) {
  throw new Error("Injected minimal page resources must be web-accessible");
}
const manifestText = JSON.stringify(manifest);
for (const legacy of [
  "main-adapter.js",
  "lib/adapters.js",
  "lib/player-state.js",
  "lib/youtube-runtime.js",
  "background.js"
]) {
  if (manifestText.includes(legacy)) {
    throw new Error(`Legacy runtime is still referenced: ${legacy}`);
  }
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
const sourceRoot = fileURLToPath(new URL("src", root));
const sourceFiles = await files(sourceRoot);
const allowedSourceFiles = new Set([
  "_locales/de/messages.json",
  "_locales/en/messages.json",
  "manifest.json",
  "minimal/content.js",
  "minimal/page.js",
  "minimal/storage.js",
  "minimal/ui.js",
  "minimal/youtube-parser.js",
  "minimal/youtube.css",
  "netflix/content.js",
  "netflix/core.js",
  "netflix/netflix.css",
  "netflix/page.js",
  "netflix/providers.js",
  "netflix/storage.js"
]);
for (const file of sourceFiles) {
  const path = relative(sourceRoot, file);
  if (!allowedSourceFiles.has(path)) {
    throw new Error(`Unexpected source file outside minimal runtime: ${path}`);
  }
  const text = await readFile(file, "utf8");
  for (const rule of forbidden) {
    if (rule.test(text)) {
      throw new Error(`Forbidden pattern ${rule} in ${file}`);
    }
  }
}
process.stdout.write("Structural and privacy checks passed.\n");
