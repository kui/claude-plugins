import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test, type TestContext } from "node:test";
import {
  runTests,
  type TestRun,
} from "../../skills/diff-test-quality/run-tests.mts";
import { type Files, nodeCommand, tempDir } from "./helpers.mts";

const passed = { ok: true, skipped: false };
const failed = { ok: false, skipped: false };

const results = ({ tests }: TestRun) =>
  tests.map(({ name, label, ok, skipped }) => ({ name, label, ok, skipped }));

// 固定の文字列を標準出力に書くだけのコマンドを、テストのコマンドとして実行する。
async function readStdout(t: TestContext, stdout: string) {
  const root = tempDir(t, {
    "stdout.txt": stdout,
    "print.mjs": `import fs from "node:fs";
process.stdout.write(fs.readFileSync("stdout.txt"));`,
  });
  const command = nodeCommand("print.mjs");
  return runTests({ command, root, json: undefined, timeoutMs: 60_000 });
}

// 固定のレポートを report.json に書くだけのコマンドを、テストのコマンドとして実行する。
async function readJson(
  t: TestContext,
  toReport: (root: string) => unknown,
  files: Files = {},
) {
  const root = tempDir(t, {
    ...files,
    "write.mjs": `import fs from "node:fs";
fs.copyFileSync("fixture.json", "report.json");`,
  });
  fs.writeFileSync(
    path.join(root, "fixture.json"),
    JSON.stringify(toReport(root)),
  );
  const command = nodeCommand("write.mjs");
  return runTests({ command, root, json: "report.json", timeoutMs: 60_000 });
}

test("TAP から、suite を除いた末端のテストを読む", async (t) => {
  const tap = `TAP version 13
# Subtest: top
ok 1 - top
  ---
  duration_ms: 0.5
  ...
# Subtest: outer
    # Subtest: first
    not ok 1 - first
      ---
      error: 'ok 1 - not a result'
      ...
    # Subtest: inner
        # Subtest: deep
        ok 1 - deep
        1..1
    ok 2 - inner
    1..2
not ok 2 - outer
# Subtest: issue \\#1
ok 3 - issue \\#1
ok 4 - skipped # SKIP
ok 5 - skipped with a reason # SKIP later
not ok 6 - todo # TODO
1..6
`;
  const tests = [
    { name: "top", ...passed },
    { name: "outer > first", ...failed },
    { name: "outer > inner > deep", ...passed },
    { name: "issue #1", ...passed },
    { name: "skipped", ok: true, skipped: true },
    { name: "skipped with a reason", ok: true, skipped: true },
    { name: "todo", ok: false, skipped: true },
  ];
  for (const text of [tap, tap.replaceAll("\n", "\r\n")]) {
    const run = await readStdout(t, text);
    assert.equal(run.status, 0);
    assert.deepEqual(
      results(run),
      tests.map((r) => ({ ...r, label: r.name })),
    );
  }
});

test("node:test が実際に出す TAP を読む", async (t) => {
  const root = tempDir(t, {
    "a.test.mjs": `import { describe, test } from "node:test";
test("top #1", () => {});
describe("outer", () => {
  describe("inner", () => test("fails", () => { throw new Error("ok 1 - x"); }));
  test("skipped", { skip: true }, () => {});
});`,
  });
  const context = process.env["NODE_TEST_CONTEXT"];
  // 残すと、内側の node --test が TAP ではなく親に渡す形式で出力する。
  delete process.env["NODE_TEST_CONTEXT"];
  t.after(() => {
    if (context !== undefined) process.env["NODE_TEST_CONTEXT"] = context;
  });
  const run = await runTests({
    command: nodeCommand("--test", "--test-reporter=tap", "a.test.mjs"),
    root,
    json: undefined,
    timeoutMs: 60_000,
  });
  assert.equal(run.status, 1);
  assert.deepEqual(results(run), [
    { name: "top #1", label: "top #1", ...passed },
    {
      name: "outer > inner > fails",
      label: "outer > inner > fails",
      ...failed,
    },
    {
      name: "outer > skipped",
      label: "outer > skipped",
      ok: true,
      skipped: true,
    },
  ]);
});

test("claude plugin test の出力から、ファイルごとのテストを読む", async (t) => {
  const output = `
tests\\load.test.ts:
(fail) the file did not load
  x

tests/sub/a.test.tsx:
(pass) g > ok one [2.29ms]
(fail) g > bad [11.17ms]
  AssertionError: expect(received).toBe()
  (pass) not a result [1.00ms]
(pass) top [0.36ms]

 2 pass
 2 fail
Ran 4 tests across 2 files. [0.21s]
`;
  for (const text of [output, output.replaceAll("\n", "\r\n")]) {
    const { tests } = await readStdout(t, text);
    assert.deepEqual(tests, [
      {
        name: "the file did not load",
        label: "tests/load.test.ts > the file did not load",
        ...failed,
      },
      {
        name: "g > ok one",
        label: "tests/sub/a.test.tsx > g > ok one",
        ...passed,
      },
      { name: "g > bad", label: "tests/sub/a.test.tsx > g > bad", ...failed },
      { name: "top", label: "tests/sub/a.test.tsx > top", ...passed },
    ]);
  }
});

test("vitest と jest の JSON レポートを読む", async (t) => {
  const assertion = (
    title: string,
    status: string,
    ...ancestorTitles: string[]
  ) => ({ ancestorTitles, title, status });
  const files = { "test/a.test.ts": "", "test/b.test.ts": "" };
  const toReport = (root: string) => ({
    testResults: [
      {
        name: path.join(root, "test", "a.test.ts"),
        assertionResults: [
          assertion("top", "passed"),
          assertion("bad", "failed", "outer", "inner"),
          assertion("later", "pending"),
          assertion("someday", "todo"),
        ],
      },
      {
        name: path.join(root, "test", "b.test.ts"),
        assertionResults: [assertion("top", "passed")],
      },
    ],
  });
  const { status, tests } = await readJson(t, toReport, files);
  assert.equal(status, 0);
  const a = "test/a.test.ts";
  assert.deepEqual(tests, [
    { name: "top", label: `${a} > top`, ...passed },
    {
      name: "outer > inner > bad",
      label: `${a} > outer > inner > bad`,
      ...failed,
    },
    { name: "later", label: `${a} > later`, ok: false, skipped: true },
    { name: "someday", label: `${a} > someday`, ok: false, skipped: true },
    { name: "top", label: "test/b.test.ts > top", ...passed },
  ]);
});

test("テストファイルの名前は、リンク越しでもファイルがなくても、ディレクトリからの相対パスにする", async (t) => {
  const real = fs.realpathSync.native(
    tempDir(t, {
      "a.test.ts": "",
      "write.mjs": `import fs from "node:fs";
fs.copyFileSync("fixture.json", "report.json");`,
    }),
  );
  const link = path.join(tempDir(t), "link");
  fs.symlinkSync(real, link, "junction");
  // コンテナの中のパスのように、このマシンにないファイルでも読める。
  const missing = "/app/test/b.test.ts";
  for (const [name, file] of [
    [path.join(real, "a.test.ts"), "a.test.ts"],
    [path.join(link, "a.test.ts"), "a.test.ts"],
    [missing, path.relative(link, missing).replaceAll("\\", "/")],
  ] as const) {
    const report = {
      testResults: [
        {
          name,
          assertionResults: [
            { ancestorTitles: [], title: "top", status: "passed" },
          ],
        },
      ],
    };
    fs.writeFileSync(path.join(real, "fixture.json"), JSON.stringify(report));
    const { tests } = await runTests({
      command: nodeCommand("write.mjs"),
      root: link,
      json: "report.json",
      timeoutMs: 60_000,
    });
    assert.deepEqual(
      tests.map((test) => test.label),
      [`${file} > top`],
    );
  }
});

test("Playwright の JSON レポートを読み、複数のプロジェクトの結果をまとめる", async (t) => {
  const file = "sub\\a.spec.ts";
  const spec = (title: string, ...statuses: string[]) => ({
    title,
    tests: statuses.map((status) => ({ status })),
  });
  const { tests } = await readJson(t, () => ({
    suites: [
      {
        title: "sub/a.spec.ts",
        file,
        specs: [
          spec("top", "expected", "flaky"),
          spec("second project fails", "expected", "unexpected"),
          spec("skipped everywhere", "skipped", "skipped"),
          spec("skipped in one project", "skipped", "expected"),
        ],
        suites: [
          {
            title: "group",
            file,
            specs: [spec("in group", "expected")],
            suites: [
              { title: "", file, specs: [spec("in unnamed", "expected")] },
            ],
          },
        ],
      },
    ],
  }));
  assert.deepEqual(
    tests,
    [
      { name: "top", ...passed },
      { name: "second project fails", ...failed },
      { name: "skipped everywhere", ok: true, skipped: true },
      { name: "skipped in one project", ...passed },
      { name: "group > in group", ...passed },
      { name: "group > in unnamed", ...passed },
    ].map((r) => ({ ...r, label: `sub/a.spec.ts > ${r.name}` })),
  );
});

test("JSON レポートが書かれなければ、前回のレポートを読まずに失敗にする", async (t) => {
  const root = tempDir(t, {
    "report.json": JSON.stringify({ testResults: [] }),
    "exit.mjs": "process.exit(Number(process.argv[2]));",
    "broken.mjs": `import fs from "node:fs";
fs.writeFileSync("report.json", '{"testResults": [');`,
  });
  for (const [args, status] of [
    [["exit.mjs", "0"], 1],
    [["exit.mjs", "3"], 3],
    [["broken.mjs"], 1],
  ] as const) {
    const run = await runTests({
      command: nodeCommand(...args),
      root,
      json: "report.json",
      timeoutMs: 60_000,
    });
    assert.deepEqual(run, { timeout: false, status, tests: [] });
  }
});

// close は標準出力を引き継いだプロセスが全部終わるまで来ないので、孫が残るとこのテストの timeout で失敗する。
test(
  "時間切れになったら、孫のプロセスまで止める",
  { timeout: 40_000 },
  async (t) => {
    const root = tempDir(t, {
      "parent.mjs": `import { spawnSync } from "node:child_process";
console.log("ok 1 - printed before the timeout");
spawnSync(process.execPath, ["child.mjs"], { stdio: "inherit" });`,
      "child.mjs": "setTimeout(() => {}, 90_000);",
    });
    const run = await runTests({
      command: nodeCommand("parent.mjs"),
      root,
      json: undefined,
      timeoutMs: 3_000,
    });
    assert.equal(run.timeout, true);
    assert.deepEqual(run.tests, []);
  },
);

// Linux では下げた優先度を戻せないので、このファイルの最後に置く。
test("優先度を下げるが、もっと低いときは上げない", async (t) => {
  const { PRIORITY_BELOW_NORMAL, PRIORITY_LOW } = os.constants.priority;
  await readStdout(t, "");
  assert.ok(os.getPriority() >= PRIORITY_BELOW_NORMAL);
  os.setPriority(PRIORITY_LOW);
  await readStdout(t, "");
  assert.equal(os.getPriority(), PRIORITY_LOW);
});
