// 渡されたコマンドを、plugins/ の下のフォルダごとに、そのフォルダを最後の引数に足して実行する。
// プラグインを足しても package.json を直さずにチェックされるようにするため。
import { pluginDirs, root } from "./plugins.ts";

const args = process.argv.slice(2);
const hasIf = args[0] === "--if";
const required = hasIf ? args[1] : undefined;
const command = hasIf ? args.slice(2) : args;
if ((hasIf && required === undefined) || command.length === 0) {
  throw new Error(
    "usage: bun scripts/each-plugin.ts [--if <path>] <command> [args...]",
  );
}

for (const dir of await pluginDirs(required)) {
  console.log(`$ ${[...command, dir].join(" ")}`);
  const proc = Bun.spawn([...command, dir], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  const code = await proc.exited;
  if (code !== 0) process.exit(code);
}
