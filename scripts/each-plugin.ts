// 渡されたコマンドを、plugins/ の下のフォルダごとに、そのフォルダを最後の引数に足して実行する。
// プラグインを足しても package.json を直さずにチェックされるようにするため。
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const args = process.argv.slice(2);
const required = args[0] === "--if" ? args[1] : undefined;
const command = required === undefined ? args : args.slice(2);
if (command.length === 0) {
  throw new Error(
    "usage: bun scripts/each-plugin.ts [--if <path>] <command> [args...]",
  );
}

const root = join(import.meta.dir, "..");
const entries = await readdir(join(root, "plugins"), { withFileTypes: true });
for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  const dir = `plugins/${entry.name}`;
  if (required !== undefined && !existsSync(join(root, dir, required))) {
    console.log(`skip ${dir}: no ${required}`);
    continue;
  }
  console.log(`$ ${[...command, dir].join(" ")}`);
  const proc = Bun.spawn([...command, dir], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  const code = await proc.exited;
  if (code !== 0) process.exit(code);
}
