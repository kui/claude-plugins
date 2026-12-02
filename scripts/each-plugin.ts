// Runs the given command once per directory under plugins/, with that
// directory appended as the last argument, so a new plugin is checked
// without editing package.json.
import { readdir } from "node:fs/promises";
import { join } from "node:path";

const command = process.argv.slice(2);
if (command.length === 0) {
  throw new Error("usage: bun scripts/each-plugin.ts <command> [args...]");
}

const root = join(import.meta.dir, "..");
const entries = await readdir(join(root, "plugins"), { withFileTypes: true });
for (const entry of entries) {
  if (!entry.isDirectory()) continue;
  const dir = `plugins/${entry.name}`;
  console.log(`$ ${[...command, dir].join(" ")}`);
  const proc = Bun.spawn([...command, dir], {
    cwd: root,
    stdio: ["inherit", "inherit", "inherit"],
  });
  const code = await proc.exited;
  if (code !== 0) process.exit(code);
}
