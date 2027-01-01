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
  testResults: [{ name: fs.realpathSync.native("test.mjs"), assertionResults: names.map((title) => ({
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

test("--root を省略すると、今のフォルダーのソースに当て直す", (t) => {
  const cwd = project(t, { "report.json": JSON.stringify(rerunReport()) });
  const args = ["--report", "report.json", "--out", "out.json"];
  const command = ["--", nodeCommand("test.mjs")];
  const { status, stderr } = runScript(
    "test-matrix.mts",
    [...args, ...command],
    {},
    cwd,
  );
  assert.equal(status, 0, stderr);
  const output: Output = JSON.parse(
    fs.readFileSync(path.join(cwd, "out.json"), "utf8"),
  );
  assert.deepEqual(output.results.find((r) => r.id === "minus")?.killedBy, [
    "adds",
  ]);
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
    [failing, /^baseline run must pass/],
    [silent, /baseline run must pass/],
    [changed, /^both\.mjs differs from the source/],
    [{ ...failing, ...changed }, /^baseline run must pass/],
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

// 実行のたびに、渡された番号と、ソースが書き換わっているかを runs.log に残す。
const loggingScript = `import fs from "node:fs";
const sources = Object.entries(${JSON.stringify(sources)});
const mutated = sources.some(([name, source]) => fs.readFileSync(name, "utf8") !== source);
fs.appendFileSync("runs.log", process.env.TEST_MATRIX_INDEX + " " + mutated + "\\n");
`;
const logged = (root: string) => {
  const file = path.join(root, "runs.log");
  return fs.existsSync(file)
    ? fs.readFileSync(file, "utf8").split("\n").filter(Boolean)
    : [];
};
const wait = (ms: number) =>
  `await new Promise((resolve) => setTimeout(resolve, ${ms}));\n`;
const imports = `import "./log.mjs";\n`;

function assertRestored(root: string): void {
  for (const [name, source] of Object.entries(sources))
    assert.equal(fs.readFileSync(path.join(root, name), "utf8"), source);
}

test("1 ファイルの書き換えも複数の --root に分担し、1 つのときと同じ結果にまとめる", (t) => {
  const input = report(
    mutantsIn("add.mjs", marked.add, [
      { id: "minus", replacement: "a - b" },
      { id: "one", replacement: "1" },
      { id: "loop", replacement: "a + b", status: "Timeout" },
      { id: "zero", replacement: "0" },
      { id: "broken", replacement: "a +" },
      { id: "swap", replacement: "b + a" },
    ]),
  );
  const command = ["--", nodeCommand("test.mjs")];
  const single = runMatrix(project(t), input, command).output;
  assert.deepEqual(statuses(single), [
    ["minus", "killed", ["adds"]],
    ["one", "killed", ["adds", "adds zero"]],
    ["loop", "timeout", []],
    ["zero", "killed", ["adds"]],
    ["broken", "error", []],
    ["swap", "survived", []],
  ]);

  // 1 つ目を遅くして、終わる順番をレポートの順番と変える。
  const slow = project(t, {
    "log.mjs": loggingScript,
    "test.mjs": `${imports}${testScript}${wait(1000)}`,
  });
  const fast = project(t, {
    "log.mjs": loggingScript,
    "test.mjs": imports + testScript,
  });
  const { stderr, output } = runMatrix(slow, input, [
    "--root",
    fast,
    ...command,
  ]);
  assert.deepEqual(output, single, stderr);
  for (const [i, root] of [slow, fast].entries()) {
    const runs = logged(root);
    assert.equal(runs[0], `${i} false`);
    assert.ok(runs.length > 1, `${root} ran no mutants`);
    assert.ok(runs.slice(1).every((run) => run === `${i} true`));
    assertRestored(root);
  }
});

test("--json は --root ごとのパスから読み、同じファイルになるパスは断る", (t) => {
  const links = tempDir(t);
  // vitest と同じくレポートには実パスが入るので、リンク越しでもテストの名前がそろうことも確かめる。
  const linked = (name: string) => {
    const link = path.join(links, name);
    fs.symlinkSync(project(t), link, "junction");
    return link;
  };
  const roots = [linked("a"), linked("b")] as const;
  const json = (file: string) => [
    "--root",
    roots[1],
    "--json",
    file,
    "--",
    nodeCommand("test.mjs", "results.json"),
  ];
  const { stderr, output } = runMatrix(
    roots[0],
    rerunReport(),
    json("results.json"),
  );
  assert.deepEqual(
    statuses(output)?.map(([id, status]) => [id, status]),
    [
      ["or", "survived"],
      ["loop", "timeout"],
      ["minus", "killed"],
      ["broken", "error"],
    ],
    stderr,
  );

  const shared = path.join(roots[0], "results.json");
  const refused = runMatrix(roots[0], rerunReport(), json(shared));
  assert.equal(refused.status, 1);
  assert.match(refused.stderr, /--json must be a path inside each --root/);
});

test("同じディレクトリを指す --root を 2 回渡すと、リンク越しでも断る", (t) => {
  const root = project(t, {
    "log.mjs": loggingScript,
    "test.mjs": imports + testScript,
  });
  const link = path.join(tempDir(t), "link");
  fs.symlinkSync(root, link, "junction");
  for (const second of [root, link]) {
    const { status, stderr } = runMatrix(root, rerunReport(), [
      "--root",
      second,
      "--",
      nodeCommand("test.mjs"),
    ]);
    assert.equal(status, 1);
    assert.match(stderr, /must be a different directory/);
  }
  assert.deepEqual(logged(root), []);
});

test("使えない --root が 1 つでもあれば、どれかを示して、書き換えを当てずに失敗にする", (t) => {
  const logging = {
    "log.mjs": loggingScript,
    "test.mjs": imports + testScript,
  };
  const lessTests = testScript.replace('"adds zero": add(0, 0) === 0,', "");
  const moreTests = testScript.replace(
    "const tests = {",
    'const tests = { "extra": true,',
  );
  for (const [files, message, baselines] of [
    [
      { "both.mjs": `${sources["both.mjs"]}// changed\n` },
      /both\.mjs differs from the source/,
      0,
    ],
    [
      { "test.mjs": `${imports}${testScript}\nprocess.exitCode = 1;` },
      /baseline run must pass/,
      1,
    ],
    [
      { "test.mjs": imports + lessTests },
      /different tests \(.*\): adds zero/,
      1,
    ],
    [{ "test.mjs": imports + moreTests }, /different tests \(.*\): extra/, 1],
  ] as const) {
    const good = project(t, logging);
    const bad = project(t, { ...logging, ...files });
    const { status, stderr, output } = runMatrix(good, rerunReport(), [
      "--root",
      bad,
      "--",
      nodeCommand("test.mjs"),
    ]);
    assert.equal(status, 1);
    assert.match(stderr, message);
    assert.ok(stderr.includes(bad), stderr);
    assert.equal(output, undefined);
    assert.equal(logged(good).length, baselines);
    assert.equal(logged(bad).length, baselines);
  }
});

test("同じ名前のテストの件数が --root で違うときも、書き換えを当てずに失敗にする", (t) => {
  const logging = { "log.mjs": loggingScript };
  const once = project(t, { ...logging, "test.mjs": imports + testScript });
  const twice = project(t, {
    ...logging,
    "test.mjs": `${imports}${testScript}\nconsole.log("ok 7 - adds");`,
  });
  for (const [first, second] of [
    [once, twice],
    [twice, once],
  ] as const) {
    const { status, stderr, output } = runMatrix(first, rerunReport(), [
      "--root",
      second,
      "--",
      nodeCommand("test.mjs"),
    ]);
    assert.equal(status, 1);
    assert.match(stderr, /different tests \(.*\): adds$/m);
    assert.equal(output, undefined);
  }
  for (const root of [once, twice]) assert.equal(logged(root).length, 2);
});

test("途中で失敗したら、ほかの --root で実行中のソースも元に戻してから終わる", (t) => {
  // 書き換えを当てたときだけ、まだ確かめていない add.mjs を変えるテスト。
  const breaking = project(t, {
    "test.mjs": `${testScript}
if (!both(true, true, true)) fs.appendFileSync("add.mjs", "// changed\\n");
`,
  });
  const slow = project(t, {
    "log.mjs": loggingScript,
    "test.mjs": `${imports}${testScript}
if (both(true, false, true)) ${wait(1500)}`,
  });
  const input = report({
    ...mutantsIn("both.mjs", marked.and, [
      { id: "false", replacement: "false" },
      { id: "true", replacement: "true" },
    ]),
    ...mutantsIn("add.mjs", marked.add, [
      { id: "minus", replacement: "a - b" },
      { id: "zero", replacement: "0" },
    ]),
  });
  const { status, stderr, output } = runMatrix(breaking, input, [
    "--root",
    slow,
    "--",
    nodeCommand("test.mjs"),
  ]);
  assert.equal(status, 1);
  assert.ok(stderr.startsWith(`${breaking}: add.mjs differs`), stderr);
  assert.equal(output, undefined);
  assert.equal(
    fs.readFileSync(path.join(breaking, "both.mjs"), "utf8"),
    sources["both.mjs"],
  );
  assert.deepEqual(logged(slow), ["1 false", "1 true"]);
  assertRestored(slow);
});
