// package.json で固定した Claude Code のバージョンの `claude-code` モジュールの型定義を、
// 各プラグインの tsconfig.json が読む .claude-plugin/types/ にダウンロードする。
// 型定義は Anthropic がリリースのタグごとに公開しているもので、再配布できないのでコミットしない。
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { pluginDirs, root } from "./plugins.ts";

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

for (const plugin of await pluginDirs("tsconfig.json")) {
  const dir = join(root, plugin, ".claude-plugin", "types", "claude-code");
  await mkdir(dir, { recursive: true });
  await Bun.write(join(dir, "index.d.ts"), declarations);
  console.log(`${plugin}: claude-code ${version} types`);
}
