import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import type { Mutant, Report } from "../../skills/diff-test-quality/mutant.mts";
import {
  type Files,
  nodeCommand,
  runScript,
  tempDir,
  write,
} from "./helpers.mts";
import { fakeInstrumenter, mark, report } from "./mutants.mts";

type Output = {
  tests: number;
  mutants: number;
  excluded: { id: string; status: string }[];
  notFound: string[];
  detectsNothing: string[];
  subsumed: { test: string; by: string; equal: boolean }[];
  results: {
    id: string;
    original: string;
    status: string;
    killedBy: string[];
  }[];
};

// root に report.json を置いて実行し、--out の JSON を読む。
function runMatrix(
  root: string,
  input: Report,
  args: string[] = [],
): { status: number | null; stderr: string; output: Output | undefined } {
  write(root, { "report.json": JSON.stringify(input) });
  const out = path.join(root, "out.json");
  const { status, stderr } = runScript("test-matrix.mts", [
    "--report",
    path.join(root, "report.json"),
    "--out",
    out,
    "--root",
    root,
    ...args,
  ]);
  const output = fs.existsSync(out)
    ? JSON.parse(fs.readFileSync(out, "utf8"))
    : undefined;
  return { status, stderr, output };
}

// テストの id と名前、書き換えごとの結果と killedBy から、disableBail で実行したときのレポートを作る。
function killedByReport(
  tests: Record<string, string>,
  results: [Mutant["status"], ...string[]][],
): Report {
  const { source, mutant } = mark("out = «a && b»;", "a || b");
  const mutants = results.map(([status, ...killedBy], i) => ({
    ...mutant,
    id: String(i),
    status,
    killedBy,
  }));
  return report(
    { "a.js": { source, mutants } },
    {
      config: { testRunner: "vitest", disableBail: true },
      testFiles: {
        "a.test.js": {
          tests: Object.entries(tests).map(([id, name]) => ({ id, name })),
        },
      },
    },
  );
}

test("killedBy から、何も検出しないテストとほかのテストに含まれるテストを判定する", (t) => {
  const input = killedByReport(
    { 1: "wide", 2: "narrow", 3: "same", 4: "none", 5: "overlapping" },
    [
      ["Killed", "1", "2", "3"],
      ["Killed", "1", "5"],
      ["Killed", "2", "3", "1"],
      ["Killed", "5"],
      ["Timeout", "4"],
      ["RuntimeError"],
      ["CompileError"],
      ["Survived"],
      ["Ignored"],
    ],
  );
  const { output } = runMatrix(tempDir(t), input);
  assert.ok(output);
  assert.equal(output.tests, 5);
  assert.equal(output.mutants, 7);
  assert.equal(output.results[0]?.original, "a && b");
  assert.deepEqual(output.excluded, [
    { id: "4", status: "timeout" },
    { id: "5", status: "runtimeerror" },
    { id: "6", status: "compileerror" },
  ]);
  assert.deepEqual(output.detectsNothing, ["a.test.js > none"]);
  assert.deepEqual(output.subsumed, [
    { test: "a.test.js > narrow", by: "a.test.js > wide", equal: false },
    { test: "a.test.js > same", by: "a.test.js > wide", equal: false },
  ]);
});

test("検出する書き換えが同じテストは、どちらも equal で出す", (t) => {
  const input = killedByReport({ 1: "a", 2: "b" }, [["Killed", "1", "2"]]);
  const { output } = runMatrix(tempDir(t), input);
  assert.deepEqual(output?.subsumed, [
    { test: "a.test.js > a", by: "a.test.js > b", equal: true },
    { test: "a.test.js > b", by: "a.test.js > a", equal: true },
  ]);
});

test("--candidates は、describe のつなぎ方と改行コードが違っても同じテストとみなす", (t) => {
  const root = tempDir(t, {
    "candidates.txt": "group > none\r\nno such test\r\n\r\n",
  });
  const input = killedByReport({ 1: "group none", 2: "other none" }, [
    ["Killed"],
  ]);
  const candidates = path.join(root, "candidates.txt");
  const { output } = runMatrix(root, input, ["--candidates", candidates]);
  assert.deepEqual(output?.detectsNothing, ["a.test.js > group none"]);
  assert.deepEqual(output?.notFound, ["no such test"]);
});

test("killedBy からテストを決められないレポートは断る", (t) => {
  const input = killedByReport({ 1: "a" }, [["Killed", "1"]]);
  for (const [rest, message] of [
    [{ config: { testRunner: "tap", disableBail: true } }, /tap runner/],
    [
      { config: { testRunner: "command", disableBail: true } },
      /command runner/,
    ],
    [{ config: { testRunner: "vitest" } }, /disableBail/],
    [{ testFiles: {} }, /no tests/],
  ] as const) {
    const result = runMatrix(tempDir(t), { ...input, ...rest });
    assert.equal(result.status, 1);
    assert.match(result.stderr, message);
    assert.equal(result.output, undefined);
  }
});

test("テストのコマンドが要るのにないときは、使い方を表示して失敗にする", (t) => {
  const input = killedByReport({ 1: "a" }, [["Killed", "1"]]);
  for (const args of [["--"], ["--survived"]]) {
    const { status, stderr } = runMatrix(tempDir(t), input, args);
    assert.equal(status, 1);
    assert.match(stderr, /^usage:/);
  }
});

const marked = {
  and: "export const both = (a, b, c) => «a && b» && c;\n",
  add: "export const add = (a, b) => «a + b»;\n",
};
const sources: Files = {
  "both.mjs": mark(marked.and, "").source,
  "add.mjs": mark(marked.add, "").source,
};

// 2 つのソースを確かめ、結果を TAP と、--json を渡されたときは vitest の形の JSON で出すテスト。
const testScript = `
import fs from "node:fs";
import { add } from "./add.mjs";
import { both } from "./both.mjs";
const tests = {
  "both is false": !both(true, false, false),
  "both is true": both(true, true, true),
  "adds": add(1, 2) === 3,
  "adds zero": add(0, 0) === 0,
};
const names = Object.keys(tests);
names.forEach((name, i) =>
  console.log(\`\${tests[name] ? "ok" : "not ok"} \${i + 1} - \${name}\`));
console.log("ok 5 - skipped # SKIP");
const failed = names.some((name) => !tests[name]);
if (failed) console.log("not ok 6 - a.test.mjs");
if (process.argv[2]) fs.writeFileSync(process.argv[2], JSON.stringify({
  testResults: [{ name: "a.test.mjs", assertionResults: names.map((title) => ({
    ancestorTitles: [], title, status: tests[title] ? "passed" : "failed",
  })) }],
}));
process.exitCode = failed ? 1 : 0;
`;

const project = (t: TestContext, files: Files = {}) =>
  tempDir(t, {
    ...fakeInstrumenter(),
    ...sources,
    "test.mjs": testScript,
    ...files,
  });

function mutantsIn(
  name: string,
  code: string,
  mutants: (Partial<Mutant> & { replacement: string })[],
): Report["files"] {
  const made = mutants.map((m) => mark(code, m.replacement, m).mutant);
  return { [name]: { source: mark(code, "").source, mutants: made } };
}

const rerunReport = () =>
  report({
    ...mutantsIn("both.mjs", marked.and, [
      { id: "or", replacement: "a || b", status: "Killed" },
      { id: "loop", replacement: "a && b", status: "Timeout" },
      { id: "ignored", replacement: "false", status: "Ignored" },
    ]),
    ...mutantsIn("add.mjs", marked.add, [
      { id: "minus", replacement: "a - b", status: "Killed" },
      { id: "swap", replacement: "b + a", status: "Survived" },
      { id: "uncovered", replacement: "0", status: "NoCoverage" },
      { id: "broken", replacement: "a +", status: "Killed" },
    ]),
  });
const statuses = (output: Output | undefined) =>
  output?.results.map((r) => [r.id, r.status, r.killedBy]);

test("書き換えを 1 件ずつ当て直して表を作り、ソースを元に戻す", (t) => {
  const root = project(t);
  const command = ["--", nodeCommand("test.mjs")];
  const { stderr, output } = runMatrix(root, rerunReport(), command);
  assert.deepEqual(
    statuses(output),
    [
      // 囲まずに当てると a || (b && c) になり、"both is false" が失敗する。
      ["or", "survived", []],
      ["loop", "timeout", []],
      ["minus", "killed", ["adds"]],
      ["broken", "error", []],
    ],
    stderr,
  );
  assert.equal(output?.tests, 4);
  assert.deepEqual(output?.excluded, [
    { id: "or", status: "survived" },
    { id: "loop", status: "timeout" },
    { id: "broken", status: "error" },
  ]);
  for (const [name, source] of Object.entries(sources))
    assert.equal(fs.readFileSync(path.join(root, name), "utf8"), source);
});

test("--survived は残った書き換えだけを、--all は無視したもの以外の全部を当て直す", (t) => {
  const command = ["--", nodeCommand("test.mjs")];
  const survived = runMatrix(project(t), rerunReport(), [
    "--survived",
    ...command,
  ]).output;
  assert.deepEqual(statuses(survived), [
    ["loop", "timeout", []],
    ["swap", "survived", []],
    ["uncovered", "killed", ["adds"]],
  ]);
  assert.deepEqual(survived?.excluded, [{ id: "loop", status: "timeout" }]);

  const all = runMatrix(project(t), rerunReport(), ["--all", ...command]);
  assert.deepEqual(
    all.output?.results.map((r) => [r.id, r.status]),
    [
      ["or", "survived"],
      ["loop", "survived"],
      ["minus", "killed"],
      ["swap", "survived"],
      ["uncovered", "killed"],
      ["broken", "error"],
    ],
  );
  assert.deepEqual(all.output?.excluded, [{ id: "broken", status: "error" }]);
});

test("--json を渡すと、テストの結果を JSON レポートから読む", (t) => {
  const { output } = runMatrix(project(t), rerunReport(), [
    "--json",
    "results.json",
    "--",
    nodeCommand("test.mjs", "results.json"),
  ]);
  assert.deepEqual(
    output?.results.find((r) => r.id === "minus")?.killedBy.length,
    1,
  );
});

test("終わらない書き換えは timeout にする", (t) => {
  const input = report(
    mutantsIn("add.mjs", marked.add, [
      {
        id: "loop",
        replacement: "{ for (;;); }",
        mutatorName: "BlockStatement",
      },
    ]),
  );
  const { output } = runMatrix(project(t), input, [
    "--timeout",
    "5",
    "--",
    nodeCommand("test.mjs"),
  ]);
  assert.deepEqual(statuses(output), [["loop", "timeout", []]]);
});

test("書き換える前のテストが失敗するか、ソースがレポートと違えば、当て直さない", (t) => {
  const failing = { "test.mjs": `${testScript}\nprocess.exitCode = 1;` };
  const silent = { "test.mjs": "" };
  const changed = { "both.mjs": `${sources["both.mjs"]}// changed\n` };
  for (const [files, message] of [
    [failing, /baseline run must pass/],
    [silent, /baseline run must pass/],
    [changed, /both\.mjs differs from the source/],
  ] as const) {
    const { status, stderr, output } = runMatrix(
      project(t, files),
      rerunReport(),
      ["--", nodeCommand("test.mjs")],
    );
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.equal(output, undefined);
  }
});
