// 書き換えごとに失敗したテストの表から、何も検出しないテストと、ほかのテストに含まれるテストを判定する。
// "--" のあとにテストのコマンドがなければレポートの killedBy を読み、あれば書き換えを 1 件ずつソースに当て直す。
import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import {
  createMutantApplier,
  type Mutant,
  originalCode,
  type Report,
} from "./mutant.mts";
import { runTests, type TestRun } from "./run-tests.mts";

type Result = {
  id: string;
  file: string;
  line: number;
  mutator: string;
  original: string;
  replacement: string;
  status: string;
  killedBy: string[];
};
type Job = {
  index: number;
  file: string;
  source: string;
  mutant: Mutant;
  // 当て直さない書き換えでは undefined。
  mutated: string | undefined;
};
type Matrix = { tests: { name: string; label: string }[]; results: Result[] };

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

const { values: opts, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    report: { type: "string" },
    out: { type: "string" },
    candidates: { type: "string" },
    root: { type: "string", multiple: true, default: ["."] },
    timeout: { type: "string", default: "120" },
    all: { type: "boolean", default: false },
    survived: { type: "boolean", default: false },
    json: { type: "string" },
  },
});
const command = positionals.join(" ");
if (
  !opts.report ||
  !opts.out ||
  (!command && (opts.survived || process.argv.includes("--")))
)
  fail(
    "usage: node test-matrix.mts --report <stryker json> --out <json> [--candidates <file>]\n" +
      "         [[--root <dir>]... [--timeout <s>] [--all | --survived] [--json <vitest/jest/playwright json report>] -- <test command>]",
  );
const roots = opts.root.map((root) => path.resolve(root));
const run = (root: string) =>
  runTests({
    command,
    root,
    json: opts.json,
    timeoutMs: Number(opts.timeout) * 1000,
    env: { TEST_MATRIX_INDEX: String(roots.indexOf(root)) },
  });

// レポートの status のうち、どのテストが書き換えを検出したのか決められず、判定から外すもの。
const EXCLUDED: Mutant["status"][] = [
  "Timeout",
  "RuntimeError",
  "CompileError",
];

function toResult(
  file: string,
  source: string,
  m: Mutant,
  status: string,
  killedBy: string[],
): Result {
  return {
    id: m.id,
    file,
    line: m.location.start.line,
    mutator: m.mutatorName,
    original: originalCode(source, m),
    replacement: m.replacement,
    status,
    killedBy,
  };
}

function readKilledBy(report: Report): Matrix {
  const { testRunner, disableBail } = report.config ?? {};
  if (testRunner === "tap" || testRunner === "command")
    fail(
      `the ${testRunner} runner does not report individual tests; pass a test command after "--".`,
    );
  // disableBail がないと killedBy は最初の 1 件だけになり、残りのテストが「何も検出しない」と誤って出る。
  if (disableBail !== true) fail('run Stryker with "disableBail": true first.');
  const tests = Object.entries(report.testFiles ?? {}).flatMap(([file, f]) =>
    f.tests.map((t) => ({
      id: t.id,
      name: t.name,
      label: file ? `${file} > ${t.name}` : t.name,
    })),
  );
  if (tests.length === 0) fail("the report has no tests.");
  const labels = new Map(tests.map((t) => [t.id, t.label]));
  const results: Result[] = [];
  for (const [file, { source, mutants }] of Object.entries(report.files))
    for (const m of mutants)
      if (m.status === "Killed" || EXCLUDED.includes(m.status)) {
        const killedBy = (m.killedBy ?? []).map((id) => labels.get(id) ?? id);
        results.push(
          toResult(file, source, m, m.status.toLowerCase(), killedBy),
        );
      }
  return { tests, results };
}

// --survived は、別のテストで残った書き換えだけを当て直す。
function shouldRerun({ status }: Mutant): boolean {
  if (opts.all) return true;
  if (opts.survived) return status === "Survived" || status === "NoCoverage";
  return status === "Killed";
}

// ほかの worktree に書き換えが残っている間も投げるので、fail() のようにその場で終わらせない。
class SourceMismatch extends Error {}

const inRoot = (root: string, message: string) =>
  roots.length > 1 ? `${root}: ${message}` : message;

function checkSource(file: string, source: string): void {
  for (const root of roots)
    if (fs.readFileSync(path.join(root, file), "utf8") !== source)
      throw new SourceMismatch(
        inRoot(root, `${file} differs from the source in the report.`),
      );
}

function checkRoots(report: Report): void {
  const unique = (paths: string[]) => new Set(paths).size === paths.length;
  if (!unique(roots.map((root) => fs.realpathSync.native(root))))
    fail("each --root must be a different directory.");
  const { json } = opts;
  if (json && !unique(roots.map((root) => path.resolve(root, json))))
    fail("--json must be a path inside each --root.");
  for (const [file, { source }] of Object.entries(report.files))
    checkSource(file, source);
}

async function runBaselines(): Promise<Matrix["tests"]> {
  // 同時に実行して、ポートの取り合いなど、並行にしたときだけ起きる失敗も見つける。
  const baselines = await Promise.all(roots.map(run));
  const passed = baselines.map((baseline, i) => {
    const tests = baseline.tests.filter((t) => t.ok && !t.skipped);
    if (baseline.timeout || baseline.status !== 0 || tests.length === 0)
      fail(
        inRoot(
          roots[i] ?? "",
          "baseline run must pass and print TAP or claude plugin test output (or write --json); fix that first.",
        ),
      );
    return tests;
  });
  const [first = [], ...others] = passed;
  others.forEach((tests, i) => {
    // 同じ名前のテストは、件数も比べる。
    const unmatched = tests.map((t) => t.label);
    const missing = first.find(({ label }) => {
      const at = unmatched.indexOf(label);
      if (at >= 0) unmatched.splice(at, 1);
      return at < 0;
    });
    const different = missing?.label ?? unmatched[0];
    if (different !== undefined)
      fail(
        `the baseline runs in ${roots[0]} and ${roots[i + 1]} passed different tests (names and counts must match): ${different}`,
      );
  });
  return first;
}

function* createJobs(report: Report): Generator<Job, void> {
  let index = 0;
  for (const [file, { source, mutants }] of Object.entries(report.files)) {
    checkSource(file, source);
    const applyMutant = createMutantApplier(roots[0] ?? ".", file, source);
    for (const mutant of mutants) {
      if (mutant.status === "Ignored") continue;
      let mutated: string | undefined;
      if (shouldRerun(mutant)) mutated = applyMutant(mutant);
      else if (!EXCLUDED.includes(mutant.status)) continue;
      yield { index: index++, file, source, mutant, mutated };
    }
  }
}

async function rerunMutants(report: Report): Promise<Matrix> {
  if (roots.length > 1) checkRoots(report);
  const tests = await runBaselines();
  const known = new Set(tests.map((t) => t.label));

  async function rerun(
    root: string,
    { file, source, mutant, mutated }: Job,
  ): Promise<Result> {
    if (mutated === undefined)
      return toResult(file, source, mutant, mutant.status.toLowerCase(), []);
    const target = path.join(root, file);
    fs.writeFileSync(target, mutated);
    let outcome: TestRun;
    try {
      outcome = await run(root);
    } finally {
      fs.writeFileSync(target, source);
    }
    // テストファイルを読み込めなかったときの、ファイル単位の失敗は数えない。
    const killedBy = outcome.tests
      .filter((t) => !t.ok && !t.skipped && known.has(t.label))
      .map((t) => t.label);
    let status = "killed";
    if (outcome.timeout) status = "timeout";
    else if (outcome.status === 0) status = "survived";
    else if (killedBy.length === 0) status = "error";
    return toResult(file, source, mutant, status, killedBy);
  }

  const results: Result[] = [];
  const jobs = createJobs(report);
  // 1 つのジェネレーターから取り合う。どこかで例外が出るとジェネレーターも終わり、ほかの worktree は次を始めない。
  const workers = roots.map(async (root) => {
    for (const job of jobs) {
      const result = await rerun(root, job);
      results[job.index] = result;
      console.log(
        `${result.file}:${result.line} #${result.id} ${result.status} ${result.killedBy.length}`,
      );
    }
  });
  // 先に終了すると、実行中の worktree のソースが書き換わったまま残る。
  for (const settled of await Promise.allSettled(workers))
    if (settled.status === "rejected") throw settled.reason;
  return { tests, results };
}

const report: Report = JSON.parse(fs.readFileSync(opts.report, "utf8"));
const { tests, results } = command
  ? await rerunMutants(report).catch((error: unknown) => {
      if (error instanceof SourceMismatch) fail(error.message);
      throw error;
    })
  : readKilledBy(report);

// describe とテストの名前のつなぎ方はランナーで違う（vitest 5 は " > "、jest と mocha は空白）ので、そろえて比べる。
const normalize = (name: string) => name.replaceAll(" > ", " ");
const wanted = opts.candidates
  ? fs.readFileSync(opts.candidates, "utf8").split(/\r?\n/).filter(Boolean)
  : tests.map((t) => t.name);
const wantedNames = new Set(wanted.map(normalize));
const knownNames = new Set(tests.map((t) => normalize(t.name)));
const notFound = wanted.filter((name) => !knownNames.has(normalize(name)));
const candidates = new Set(
  tests.filter((t) => wantedNames.has(normalize(t.name))).map((t) => t.label),
);
const kills = new Map(tests.map((t) => [t.label, new Set<string>()]));
for (const r of results)
  if (r.status === "killed")
    for (const t of r.killedBy) kills.get(t)?.add(r.id);

const candidateKills = [...kills].filter(([t]) => candidates.has(t));
const detectsNothing = candidateKills
  .filter(([, mine]) => mine.size === 0)
  .map(([t]) => t);
const subsumed: { test: string; by: string; equal: boolean }[] = [];
for (const [t, mine] of candidateKills) {
  if (mine.size === 0) continue;
  for (const [other, theirs] of kills) {
    if (other === t || theirs.size < mine.size) continue;
    if ([...mine].every((id) => theirs.has(id))) {
      subsumed.push({ test: t, by: other, equal: theirs.size === mine.size });
      break;
    }
  }
}

const excluded = results
  .filter(
    (r) =>
      r.status !== "killed" &&
      !((opts.all || opts.survived) && r.status === "survived"),
  )
  .map((r) => ({ id: r.id, status: r.status }));
fs.writeFileSync(
  opts.out,
  JSON.stringify(
    {
      tests: tests.length,
      mutants: results.length,
      excluded,
      notFound,
      detectsNothing,
      subsumed,
      results,
    },
    null,
    2,
  ),
);
console.log(
  `tests=${tests.length} mutants=${results.length} excluded=${excluded.length} notFound=${notFound.length} detectsNothing=${detectsNothing.length} subsumed=${subsumed.length}`,
);
