// 比較の基準から変わった行（--full のファイルは全体）を Stryker で書き換え、残った書き換えを元のコードと並べて表示する。
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { originalCode, type Report } from "./mutant.mts";

type LineRange = { file: string; start: number; end: number };

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values: opts, positionals: paths } = parseArgs({
  allowPositionals: true,
  options: {
    base: { type: "string" },
    root: { type: "string", default: "." },
    config: { type: "string" },
    report: { type: "string", default: "reports/mutation.json" },
    full: { type: "string", multiple: true, default: [] },
  },
});
if (!opts.base || paths.length === 0)
  fail(
    "usage: node stryker-diff.mts --base <commit> [--root <dir>] [--config <stryker config>] [--report <json>] [--full <file>]... -- <file>...",
  );
const { base } = opts;
const root = path.resolve(opts.root);
const reportFile = path.resolve(root, opts.report);

// パスを絞ると名前の変更が「全部の行を追加」になるので、絞らずに取って、あとで選ぶ。
function changedRanges(): LineRange[] {
  const git = (...args: string[]) =>
    execFileSync("git", ["-c", "core.quotePath=false", ...args], {
      cwd: root,
      encoding: "utf8",
      maxBuffer: 256 * 1024 * 1024,
    });
  const selected = new Set(
    git("ls-files", "-z", "--error-unmatch", "--", ...paths).split("\0"),
  );
  const lines = git(
    "diff",
    "--merge-base",
    "--relative",
    "--unified=0",
    "--find-renames",
    "--no-color",
    "--no-ext-diff",
    "--src-prefix=a/",
    "--dst-prefix=b/",
    base,
  ).split("\n");
  const ranges: LineRange[] = [];
  let file: string | undefined;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? "";
    if (line.startsWith("+++ ")) file = line.slice(6).trimEnd();
    const m = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/.exec(line);
    if (!m) continue;
    const removed = Number(m[1] ?? 1);
    const start = Number(m[2]);
    const added = Number(m[3] ?? 1);
    // 中身の行が "+++ " や "@@ " で始まることがあるので、読み飛ばす。
    i += removed + added;
    if (added > 0 && file !== undefined && selected.has(file))
      ranges.push({ file, start, end: start + added - 1 });
  }
  return ranges;
}

// `[id].ts` のような名前が glob として読まれないようにする。
const escapeGlob = (file: string) => file.replace(/[[\]*?]/g, "[$&]");

function findConfig(): string {
  if (opts.config) return path.resolve(root, opts.config);
  for (const prefix of ["", "."])
    for (const suffix of [".conf", ".config"])
      for (const ext of ["json", "js", "mjs", "cjs", "ts", "mts", "cts"]) {
        const file = path.join(root, `${prefix}stryker${suffix}.${ext}`);
        if (fs.existsSync(file)) return file;
      }
  return fail("no Stryker config in the root; write one and pass --config.");
}

for (const file of opts.full)
  if (!fs.existsSync(path.join(root, file))) fail(`${file} does not exist.`);
const ranges = changedRanges();
if (ranges.length === 0) fail(`no changed lines in ${paths.join(" ")}`);
for (const r of ranges) console.log(`mutate ${r.file}:${r.start}-${r.end}`);
for (const file of opts.full) console.log(`mutate ${file}`);

const configFile = findConfig();
const overrides = {
  mutate: [
    ...ranges.map((r) => `${escapeGlob(r.file)}:${r.start}-${r.end}`),
    ...opts.full.map(escapeGlob),
  ],
  disableBail: true,
  // 前の結果を使い回すと、disableBail なしで作った killedBy が混ざる。
  incremental: false,
  reporters: ["json"],
  jsonReporter: { fileName: reportFile },
};
const baseSource = configFile.endsWith(".json")
  ? `const base = ${fs.readFileSync(configFile, "utf8")};`
  : `import base from ${JSON.stringify(pathToFileURL(configFile).href)};`;
const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stryker-diff-"));
let status: number | null;
try {
  const tempConfig = path.join(tempDir, "stryker.config.mjs");
  fs.writeFileSync(
    tempConfig,
    `${baseSource}
export default {
  ...base,
  ...${JSON.stringify(overrides)},
  thresholds: { ...base.thresholds, break: null },
};
`,
  );
  fs.rmSync(reportFile, { force: true });
  const core = createRequire(path.join(root, "package.json")).resolve(
    "@stryker-mutator/core/package.json",
  );
  ({ status } = spawnSync(
    process.execPath,
    [path.join(path.dirname(core), "bin/stryker.js"), "run", tempConfig],
    { cwd: root, stdio: "inherit" },
  ));
} finally {
  fs.rmSync(tempDir, { recursive: true, force: true });
}
if (status !== 0 || !fs.existsSync(reportFile))
  fail(`Stryker failed (exit ${status}).`);

const oneLine = (code: string) => code.replace(/\s+/g, " ").trim();
const counts: Record<string, number> = {};
const report: Report = JSON.parse(fs.readFileSync(reportFile, "utf8"));
for (const [file, { source, mutants }] of Object.entries(report.files))
  for (const m of mutants) {
    counts[m.status] = (counts[m.status] ?? 0) + 1;
    if (!["Survived", "NoCoverage", "Timeout"].includes(m.status)) continue;
    const { line, column } = m.location.start;
    console.log(
      `\n${m.status} ${file}:${line}:${column} ${m.mutatorName} #${m.id}`,
    );
    console.log(`  - ${oneLine(originalCode(source, m))}`);
    console.log(`  + ${oneLine(m.replacement)}`);
  }
console.log(`\n${JSON.stringify(counts)}`);
