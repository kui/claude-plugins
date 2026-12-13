import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

export const root = join(import.meta.dir, "..");

// 打ち間違えたパスで全プラグインを飛ばし、チェックが 1 件も走らずに成功するのを防ぐため、0 件は失敗にする。
export async function pluginDirs(required?: string): Promise<string[]> {
  const entries = await readdir(join(root, "plugins"), { withFileTypes: true });
  const dirs = entries
    .filter((entry) => entry.isDirectory())
    .map((entry) => `plugins/${entry.name}`)
    .filter(
      (dir) => required === undefined || existsSync(join(root, dir, required)),
    );
  if (dirs.length === 0) {
    throw new Error(`no plugin has ${required ?? "a folder"} under plugins/`);
  }
  return dirs;
}
