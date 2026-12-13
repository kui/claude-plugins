// Stryker のレポートの書き換えを 1 件ずつソースに直接当ててテストを実行し、書き換えごとに失敗したテストを記録する。
// テストが workerd など別の実行環境で動くと、Stryker が書き換えを切り替える環境変数（__STRYKER_ACTIVE_MUTANT__）が
// 届かず、すべての書き換えが Survived になる。そのときにこのスクリプトで計測する。
//
// 使い方:
//   node apply-mutants.mjs --root <worktree> --report <mutation.json> --out <result.json> \
//     --json <vitest の JSON レポートの出力先> -- <テストのコマンド>
// テストのコマンドは、--json に書いたパスへ vitest の JSON レポートを出すものにする。例:
//   -- npx vitest run --project admin --reporter=json --outputFile=<--json と同じパス>
// 結果は [{ id, file, line, mutator, original, replacement, failed: [テストの完全な名前...] }]。
// failed が空なら Survived、"<テストを実行できなかった>" を含むならテストの実行自体が失敗している。
import { execSync } from "node:child_process";
import { readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const sep = process.argv.indexOf("--");
const opts = Object.fromEntries(
  process.argv
    .slice(2, sep < 0 ? undefined : sep)
    .reduce(
      (acc, a, i, arr) =>
        a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]]] : acc,
      [],
    ),
);
const command = sep < 0 ? "" : process.argv.slice(sep + 1).join(" ");
if (!opts.root || !opts.report || !opts.out || !opts.json || !command) {
  console.error(
    "usage: apply-mutants.mjs --root R --report P --out O --json J -- <test command>",
  );
  process.exit(2);
}

function offset(src, { line, column }) {
  const lines = src.split("\n");
  let o = 0;
  for (let i = 0; i < line - 1; i++) o += lines[i].length + 1;
  return o + column - 1;
}

// Stryker は書き換えを括弧で囲んだ式として当てる。囲まずに置くと `a && b ?? ""` のように
// 別の式（またはパースできない式）になるので、ブロックと文以外は括弧で囲む
function wrap(replacement) {
  const t = replacement.trim();
  return t.startsWith("{") || t.endsWith(";")
    ? replacement
    : `(${replacement})`;
}

function runTests() {
  rmSync(opts.json, { force: true });
  try {
    execSync(command, { cwd: opts.root, stdio: "ignore", timeout: 180000 });
  } catch {
    // テストの失敗は終了コードで返るので、JSON レポートを読んで判定する
  }
  try {
    const r = JSON.parse(readFileSync(opts.json, "utf8"));
    const failed = [];
    let total = 0;
    for (const f of r.testResults)
      for (const a of f.assertionResults) {
        total++;
        if (a.status !== "passed") failed.push(a.fullName);
      }
    return { failed, total };
  } catch {
    return { failed: ["<テストを実行できなかった>"], total: 0 };
  }
}

const report = JSON.parse(readFileSync(opts.report, "utf8"));
const baseline = runTests();
console.log(
  `baseline: ${baseline.total} tests, ${baseline.failed.length} failed`,
);
if (baseline.total === 0 || baseline.failed.length > 0) process.exit(1);

const results = [];
for (const [file, { source, mutants }] of Object.entries(report.files)) {
  const path = join(opts.root, file);
  const original = readFileSync(path, "utf8");
  if (original !== source)
    throw new Error(`${file} がレポートを作ったときと違う`);
  try {
    for (const m of mutants) {
      const s = offset(source, m.location.start);
      const e = offset(source, m.location.end);
      writeFileSync(
        path,
        source.slice(0, s) + wrap(m.replacement) + source.slice(e),
      );
      const { failed } = runTests();
      results.push({
        id: m.id,
        file,
        line: m.location.start.line,
        mutator: m.mutatorName,
        original: source.slice(s, e),
        replacement: m.replacement,
        failed,
      });
      process.stdout.write(failed.length ? "K" : "S");
    }
  } finally {
    writeFileSync(path, original);
  }
}
writeFileSync(opts.out, JSON.stringify(results, null, 1));
console.log(
  `\nkilled ${results.filter((r) => r.failed.length).length} / ${results.length}`,
);
