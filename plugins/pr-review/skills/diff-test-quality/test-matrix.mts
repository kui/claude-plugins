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
    root: { type: "string", default: "." },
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
      "         [[--root <dir>] [--timeout <s>] [--all | --survived] [--json <vitest/jest/playwright json report>] -- <test command>]",
  );
const root = path.resolve(opts.root);
const run = () =>
  runTests({
    command,
    root,
    json: opts.json,
    timeoutMs: Number(opts.timeout) * 1000,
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

async function rerunMutants(report: Report): Promise<Matrix> {
  const baseline = await run();
  const tests = baseline.tests.filter((t) => t.ok && !t.skipped);
  if (baseline.timeout || baseline.status !== 0 || tests.length === 0)
    fail(
      "baseline run must pass and print TAP or claude plugin test output (or write --json); fix that first.",
    );
  const known = new Set(tests.map((t) => t.label));

  async function rerun(
    file: string,
    source: string,
    mutated: string,
    m: Mutant,
  ): Promise<Result> {
    const target = path.join(root, file);
    fs.writeFileSync(target, mutated);
    let outcome: TestRun;
    try {
      outcome = await run();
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
    return toResult(file, source, m, status, killedBy);
  }

  const results: Result[] = [];
  for (const [file, { source, mutants }] of Object.entries(report.files)) {
    if (fs.readFileSync(path.join(root, file), "utf8") !== source)
      fail(`${file} differs from the source in the report.`);
    const applyMutant = createMutantApplier(root, file, source);
    for (const m of mutants) {
      if (m.status === "Ignored") continue;
      let result: Result;
      if (shouldRerun(m)) result = await rerun(file, source, applyMutant(m), m);
      else if (EXCLUDED.includes(m.status))
        result = toResult(file, source, m, m.status.toLowerCase(), []);
      else continue;
      results.push(result);
      console.log(
        `${file}:${result.line} #${m.id} ${result.status} ${result.killedBy.length}`,
      );
    }
  }
  return { tests, results };
}

const report: Report = JSON.parse(fs.readFileSync(opts.report, "utf8"));
const { tests, results } = command
  ? await rerunMutants(report)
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
