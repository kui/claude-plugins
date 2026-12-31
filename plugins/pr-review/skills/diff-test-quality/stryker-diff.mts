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
  const mergeBase = git("merge-base", base, "HEAD").trim();
  // ":100644 100644 <sha> <sha> M\0file\0" の並び。名前の変更は "… R087\0old\0new\0"。
  const entries = git(
    "diff",
    "--relative",
    "--raw",
    "-z",
    "--find-renames",
    "--diff-filter=d",
    mergeBase,
  ).split("\0");
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "stryker-diff-"));
  const ranges: LineRange[] = [];
  try {
    for (let i = 0; i + 1 < entries.length;) {
      const meta = (entries[i++] ?? "").split(" ");
      const [oldMode = "", newMode, , , status = ""] = meta;
      const before = entries[i++] ?? "";
      const file = status.startsWith("R") ? (entries[i++] ?? "") : before;
      // モード 160000 はサブモジュールで、読むファイルがない。000000 はその側にファイルがない。
      if (!selected.has(file) || newMode === "160000") continue;
      const old = [":000000", ":160000"].includes(oldMode)
        ? ""
        : git("show", `${mergeBase}:./${before}`);
      const current = fs.readFileSync(path.join(root, file), "utf8");
      for (const [start, count] of addedLines(tempDir, old, current))
        ranges.push({ file, start, end: start + count - 1 });
    }
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
  return ranges;
}

function addedLines(
  dir: string,
  old: string,
  current: string,
): [start: number, count: number][] {
  // -b は行頭の空白が 0 文字と 1 文字以上の行を別とみなすので、空でない行の頭に 1 文字足して比べる。
  for (const [name, text] of Object.entries({ old, current }))
    fs.writeFileSync(path.join(dir, name), text.replace(/^(?!$)/gm, " "));
  const { status, stdout, stderr } = spawnSync(
    "git",
    [
      "diff",
      "--no-index",
      "--ignore-space-change",
      "--unified=0",
      "--no-color",
      "--no-ext-diff",
      "--no-textconv",
      "old",
      "current",
    ],
    { cwd: dir, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  // --no-index の終了コードは、差があると 1。
  if (status !== 0 && status !== 1)
    throw new Error(`git diff failed: ${stderr}`);
  return [...stdout.matchAll(/^@@ -\S+ \+(\d+)(?:,(\d+))? @@/gm)]
    .map((m): [number, number] => [Number(m[1]), Number(m[2] ?? 1)])
    .filter(([, count]) => count > 0);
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
if (ranges.length === 0 && opts.full.length === 0)
  fail(`no changed lines in ${paths.join(" ")}`);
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
