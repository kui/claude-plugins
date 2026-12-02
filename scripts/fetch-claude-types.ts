// Downloads the `claude-code` module's type declarations for the Claude Code
// version pinned in package.json into each plugin's .claude-plugin/types/,
// where its tsconfig.json reads them. Anthropic publishes them per release
// tag; they are not ours to commit.
import { mkdir, readdir } from "node:fs/promises";
import { join } from "node:path";

const root = join(import.meta.dir, "..");
const pkg = await Bun.file(join(root, "package.json")).json();
const version: unknown = pkg.devDependencies?.["@anthropic-ai/claude-code"];
if (typeof version !== "string" || !/^\d+\.\d+\.\d+$/.test(version)) {
  throw new Error(
    `pin @anthropic-ai/claude-code to an exact version in package.json, not ${String(version)}`,
  );
}

const url = `https://raw.githubusercontent.com/anthropics/claude-code/v${version}/mods/types/claude-code.d.ts`;
const response = await fetch(url);
if (!response.ok) {
  throw new Error(`${url}: ${response.status} ${response.statusText}`);
}
const declarations = await response.text();

const plugins = join(root, "plugins");
for (const entry of await readdir(plugins, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue;
  const dir = join(
    plugins,
    entry.name,
    ".claude-plugin",
    "types",
    "claude-code",
  );
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "index.d.ts"), declarations);
  console.log(`${entry.name}: claude-code ${version} types`);
}
