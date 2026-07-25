import { execFileSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = dirname(dirname(fileURLToPath(import.meta.url)));
const src = join(root, "src");
const manifestPath = join(src, "manifest.json");

function fail(message) {
  console.error(`ERROR: ${message}`);
  process.exitCode = 1;
}

function walk(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? walk(path) : [path];
  });
}

if (!existsSync(manifestPath)) {
  fail("src/manifest.json fehlt.");
  process.exit(1);
}

let manifest;
try {
  manifest = JSON.parse(readFileSync(manifestPath, "utf8"));
} catch (error) {
  fail(`manifest.json ist ungültig: ${error.message}`);
  process.exit(1);
}

const referenced = new Set();
const add = (value) => typeof value === "string" && referenced.add(value);

for (const script of manifest.background?.scripts ?? []) add(script);
add(manifest.action?.default_popup);
for (const icon of Object.values(manifest.action?.default_icon ?? {})) add(icon);
for (const icon of Object.values(manifest.icons ?? {})) add(icon);
add(manifest.options_ui?.page);
for (const item of manifest.content_scripts ?? []) {
  for (const file of item.js ?? []) add(file);
  for (const file of item.css ?? []) add(file);
}
for (const group of manifest.web_accessible_resources ?? []) {
  for (const file of group.resources ?? []) add(file);
}

for (const relative of referenced) {
  if (!existsSync(join(src, relative))) fail(`Manifest verweist auf fehlende Datei: ${relative}`);
}

for (const file of walk(src).filter((path) => path.endsWith(".js"))) {
  try {
    execFileSync(process.execPath, ["--check", file], { stdio: "pipe" });
  } catch (error) {
    fail(`JavaScript-Syntaxfehler in ${file.slice(src.length + 1)}\n${error.stderr?.toString() ?? error.message}`);
  }
}

if (!process.exitCode) {
  console.log(`OK: Manifest, ${referenced.size} referenzierte Dateien und alle JavaScript-Dateien geprüft.`);
}
