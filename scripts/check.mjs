import { readFile, readdir, stat } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const source = join(root, "src");
const manifestPath = join(source, "manifest.json");

const manifest = JSON.parse(await readFile(manifestPath, "utf8"));

const referenced = new Set([
  ...(manifest.background?.scripts || []),
  ...(manifest.content_scripts || []).flatMap((entry) => entry.js || []),
  ...(manifest.web_accessible_resources || []).flatMap((entry) => entry.resources || []),
  manifest.action?.default_popup,
  manifest.options_ui?.page,
  ...Object.values(manifest.icons || {}),
  ...Object.values(manifest.action?.default_icon || {})
].filter(Boolean));

for (const relative of referenced) {
  const path = join(source, relative);
  try {
    const info = await stat(path);
    if (!info.isFile()) throw new Error();
  } catch {
    throw new Error(`Manifest references missing file: ${relative}`);
  }
}

async function walk(directory) {
  const output = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) output.push(...await walk(path));
    else output.push(path);
  }
  return output;
}

for (const path of await walk(source)) {
  if (!path.endsWith(".js")) continue;
  const sourceText = await readFile(path, "utf8");
  if (sourceText.includes("eval(") || sourceText.includes("new Function(")) {
    throw new Error(`Unsafe dynamic code in ${path}`);
  }
  if (/(?:sk-[A-Za-z0-9_-]{16,}|Authorization:\s*Bearer\s+[A-Za-z0-9])/i.test(sourceText)) {
    throw new Error(`Possible secret in ${path}`);
  }
  execFileSync(process.execPath, ["--check", path], { stdio: "pipe" });
}

console.log(`OK: manifest and ${referenced.size} referenced files validated.`);
