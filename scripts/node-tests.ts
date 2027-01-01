// プラグインの tests/ の下の *.test.mts を、利用者がスクリプトを動かすのと同じ Node.js の node:test で実行する。
// node --test は対象が 0 件でも成功するので、ファイルをここで探し、0 件なら失敗にする。
import { root } from "./plugins.ts";

const files = [
  ...new Bun.Glob("plugins/*/tests/**/*.test.mts").scanSync(root),
].sort();
if (files.length === 0) throw new Error("no *.test.mts under plugins/*/tests/");

const proc = Bun.spawn(["node", "--test", "--test-reporter=spec", ...files], {
  cwd: root,
  stdio: ["inherit", "inherit", "inherit"],
});
process.exit(await proc.exited);
