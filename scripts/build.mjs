import { mkdir, rm, cp } from "node:fs/promises";
import { execFileSync } from "node:child_process";

await mkdir("dist", { recursive: true });
await rm("dist/lingualayer", { recursive: true, force: true });
await cp("src", "dist/lingualayer", { recursive: true });
execFileSync("npx", [
  "web-ext", "build", "--source-dir=src", "--artifacts-dir=dist",
  "--overwrite-dest"
], { stdio: "inherit" });
