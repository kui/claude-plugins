import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { cleanEnv, type Files, runScript, tempDir, write } from "./helpers.mts";
import { mark, report } from "./mutants.mts";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", args, {
    cwd,
    env: cleanEnv,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
}

function commit(root: string, files: Files = {}): void {
  write(root, files);
  git(root, "add", "--all");
  git(root, "commit", "--quiet", "--allow-empty", "--message", "test");
}

// 渡されたファイルを最初のコミットにして、base というタグを付ける。
function repository(t: TestContext, files: Files): string {
  const root = tempDir(t);
  git(root, "init", "--quiet", "--initial-branch=main");
  commit(root, { ".gitignore": "node_modules/\nreports/\n", ...files });
  git(root, "tag", "base");
  return root;
}

const lines = (...text: string[]) => text.map((line) => `${line}\n`).join("");
const numbered = (count: number) =>
  Array.from({ length: count }, (_, i) => `line${i + 1}();`);

// 表示された mutate の行。Stryker は入れていないので、コマンドはそのあとで失敗する。
function mutated(
  root: string,
  files: string[],
  { args = [], env = {} }: { args?: string[]; env?: NodeJS.ProcessEnv } = {},
): string[] {
  const { stdout, stderr } = runScript(
    "stryker-diff.mts",
    ["--root", root, "--base", "base", ...args, "--", ...files],
    env,
  );
  const ranges = [...stdout.matchAll(/^mutate (.*)$/gm)].map((m) => m[1] ?? "");
  const expected =
    ranges.length > 0 ? "no Stryker config in the root" : "no changed lines in";
  assert.ok(stderr.includes(expected), stderr);
  return ranges;
}

test("変えた行と足した行を出し、消しただけの行は出さない", (t) => {
  const before = numbered(9);
  const root = repository(t, { "a.js": lines(...before) });
  const after = [...before];
  after[7] = "changed();";
  after.splice(4, 1);
  after.splice(1, 0, "added1();", "added2();");
  write(root, { "a.js": lines(...after) });
  assert.deepEqual(mutated(root, ["a.js"]), ["a.js:2-3", "a.js:9-9"]);
});

test("インデントだけの変更は出さない", (t) => {
  const root = repository(t, {
    "a.js": lines("a();", "", "  b();"),
    "b.js": lines("a();", "b();"),
  });
  write(root, {
    "a.js": lines("  a();", "", "      b();"),
    "b.js": lines("if (x) {", "  a();", "  b();", "}"),
  });
  assert.deepEqual(mutated(root, ["a.js"]), []);
  assert.deepEqual(mutated(root, ["a.js", "b.js"]), ["b.js:1-1", "b.js:4-4"]);
});

test("1 行目が空行のファイルでも、行番号がずれない", (t) => {
  const root = repository(t, { "a.js": lines("", "a();", "b();") });
  write(root, { "a.js": lines("", "  a();", "changed();") });
  assert.deepEqual(mutated(root, ["a.js"]), ["a.js:3-3"]);
});

test("改行コードだけの変更は出さない", (t) => {
  const root = repository(t, { "a.js": lines("a();", "", "b();") });
  write(root, { "a.js": "a();\r\n\r\nchanged();\r\n" });
  assert.deepEqual(mutated(root, ["a.js"]), ["a.js:3-3"]);
});

test("ファイルの末尾に改行を足しただけの変更は出さない", (t) => {
  const root = repository(t, { "a.js": "a();\nb();" });
  write(root, { "a.js": "a();\nb();\n" });
  assert.deepEqual(mutated(root, ["a.js"]), []);
});

test("名前を変えたファイルは、中身が変わった行だけを出す", (t) => {
  const code = numbered(10);
  const root = repository(t, { "old.js": lines(...code) });
  git(root, "mv", "old.js", "new.js");
  code[3] = "changed();";
  write(root, { "new.js": lines(...code) });
  assert.deepEqual(mutated(root, ["new.js"]), ["new.js:4-4"]);
});

test("サブモジュールは読まず、サブモジュールから変わったファイルは全体を出す", (t) => {
  const root = repository(t, { "a.js": lines("a();") });
  const missingCommit = "1".repeat(40);
  const addSubmodule = (name: string) => {
    fs.mkdirSync(path.join(root, name));
    git(
      root,
      "update-index",
      "--add",
      "--cacheinfo",
      `160000,${missingCommit},${name}`,
    );
  };
  addSubmodule("replaced");
  git(root, "commit", "--quiet", "--message", "submodule");
  git(root, "tag", "--force", "base");

  addSubmodule("vendor");
  git(root, "rm", "--quiet", "--cached", "replaced");
  fs.rmdirSync(path.join(root, "replaced"));
  write(root, { replaced: lines("a();", "b();") });
  git(root, "add", "replaced");
  write(root, { "a.js": lines("changed();") });
  assert.deepEqual(mutated(root, ["a.js", "replaced", "vendor"]), [
    "a.js:1-1",
    "replaced:1-2",
  ]);
});

test("足したファイルは全体を出し、消したファイルと指定していないファイルは出さない", (t) => {
  const root = repository(t, {
    "deleted.js": lines("a();"),
    "other.js": lines("a();"),
  });
  write(root, {
    "other.js": lines("changed();"),
    "added.js": lines("a();", "", "b();"),
  });
  git(root, "add", "added.js");
  fs.rmSync(path.join(root, "deleted.js"));
  assert.deepEqual(mutated(root, ["added.js", "deleted.js"]), ["added.js:1-3"]);
});

test("分岐したあとに base の側で変わった行は出さない", (t) => {
  const code = numbered(9);
  const root = repository(t, { "a.js": lines(...code) });
  git(root, "switch", "--quiet", "--create", "topic");
  commit(root, { "a.js": lines(...code.with(1, "topic();")) });
  git(root, "switch", "--quiet", "main");
  commit(root, { "a.js": lines(...code.with(7, "main();")) });
  git(root, "tag", "--force", "base");
  git(root, "switch", "--quiet", "topic");
  assert.deepEqual(mutated(root, ["a.js"]), ["a.js:2-2"]);
});

test("--root がリポジトリのサブディレクトリなら、そこからのパスで出す", (t) => {
  const root = repository(t, {
    "a.js": lines("root();"),
    "packages/app/a.js": lines("a();", "b();"),
  });
  write(root, { "packages/app/a.js": lines("a();", "changed();") });
  assert.deepEqual(mutated(path.join(root, "packages/app"), ["a.js"]), [
    "a.js:2-2",
  ]);
});

test("利用者の git の設定で結果が変わらない", (t) => {
  const code = numbered(10);
  const root = repository(t, {
    "a.js": lines(...code),
    "old.js": lines(...code),
  });
  git(root, "mv", "old.js", "new.js");
  const changed = lines(...code.with(4, "changed();"));
  write(root, { "a.js": changed, "new.js": changed });
  write(root, { "node_modules/attributes": "* diff=custom\n" });
  const settings = {
    "core.attributesFile": path.join(root, "node_modules/attributes"),
    "color.ui": "always",
    "core.autocrlf": "true",
    "diff.context": "5",
    "diff.custom.textconv": "no-such-command",
    "diff.external": "no-such-command",
    "diff.renames": "false",
  };
  const env: NodeJS.ProcessEnv = {
    GIT_CONFIG_COUNT: String(Object.keys(settings).length),
  };
  for (const [i, [key, value]] of Object.entries(settings).entries()) {
    env[`GIT_CONFIG_KEY_${i}`] = key;
    env[`GIT_CONFIG_VALUE_${i}`] = value;
  }
  assert.deepEqual(mutated(root, ["a.js", "new.js"], { env }), [
    "a.js:5-5",
    "new.js:5-5",
  ]);
});

test("--full のファイルは、変わった行がなくても範囲なしで出す", (t) => {
  const root = repository(t, {
    "a.js": lines("a();"),
    "b.js": lines("b();"),
  });
  const args = ["--full", "b.js"];
  assert.deepEqual(mutated(root, ["a.js"], { args }), ["b.js"]);

  const missing = runScript("stryker-diff.mts", [
    "--root",
    root,
    "--base",
    "base",
    "--full",
    "no.js",
    "--",
    "a.js",
  ]);
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /no\.js does not exist/);
});

// 渡された設定を config.json に写し、stryker-report.json があればレポートとして書き出す、Stryker の代わり。
const fakeStryker: Files = {
  "node_modules/@stryker-mutator/core/package.json": "{}",
  "node_modules/@stryker-mutator/core/bin/stryker.js": `
const fs = require("node:fs");
const path = require("node:path");
const { pathToFileURL } = require("node:url");
import(pathToFileURL(process.argv[3]).href).then(({ default: config }) => {
  fs.writeFileSync("node_modules/config.json", JSON.stringify(config));
  if (!fs.existsSync("node_modules/report.json")) return;
  const { fileName } = config.jsonReporter;
  fs.mkdirSync(path.dirname(fileName), { recursive: true });
  fs.copyFileSync("node_modules/report.json", fileName);
  process.exitCode = config.exitCode ?? 0;
});`,
};

function runStryker(root: string, ...args: string[]) {
  const result = runScript("stryker-diff.mts", [
    "--root",
    root,
    "--base",
    "base",
    ...args,
  ]);
  const configFile = path.join(root, "node_modules/config.json");
  return {
    ...result,
    config: fs.existsSync(configFile)
      ? JSON.parse(fs.readFileSync(configFile, "utf8"))
      : undefined,
  };
}

test("元の設定に、変わった行の範囲と表を作るのに要る設定を重ねて Stryker に渡す", (t) => {
  const base = {
    testRunner: "vitest",
    mutate: ["src/**"],
    disableBail: false,
    incremental: true,
    thresholds: { high: 90, low: 70, break: 50 },
  };
  for (const [name, text] of [
    ["stryker.conf.json", JSON.stringify(base)],
    [".stryker.config.mjs", `export default ${JSON.stringify(base)};`],
  ] as const) {
    const root = repository(t, {
      "[id].js": lines("a();", "b();"),
      "(群)/[slug].js": lines("a();"),
      [name]: text,
    });
    write(root, { "[id].js": lines("a();", "changed();"), ...fakeStryker });
    write(root, { "node_modules/report.json": JSON.stringify(report({})) });
    const { status, stderr, config } = runStryker(
      root,
      "--full",
      "(群)/[slug].js",
      "--",
      "[id].js",
    );
    assert.equal(status, 0, stderr);
    assert.deepEqual(config, {
      testRunner: "vitest",
      mutate: ["[[]id[]].js:2-2", "(群)/[[]slug[]].js"],
      disableBail: true,
      incremental: false,
      reporters: ["json"],
      jsonReporter: { fileName: path.join(root, "reports/mutation.json") },
      thresholds: { high: 90, low: 70, break: null },
    });
  }
});

test("テストが失敗しなかった書き換えを、元のコードと並べて表示する", (t) => {
  const root = repository(t, {
    "a.js": lines("a();"),
    "stryker.conf.json": "{}",
  });
  write(root, { "a.js": lines("if (a &&", "    b) c();"), ...fakeStryker });
  const marked = "if («a &&\n    b») c();\n";
  const { source, mutant } = mark(marked, "a ||\n  b", {
    mutatorName: "LogicalOperator",
  });
  const mutants = (
    ["Survived", "NoCoverage", "Timeout", "Killed", "Killed"] as const
  ).map((status, i) => ({ ...mutant, status, id: String(i) }));
  write(root, {
    "node_modules/report.json": JSON.stringify(
      report({ "a.js": { source, mutants } }),
    ),
  });
  const { status, stdout } = runStryker(root, "--", "a.js");
  assert.equal(status, 0);
  const shown = (name: string, id: number) =>
    `\n${name} a.js:1:5 LogicalOperator #${id}\n  - a && b\n  + a || b\n`;
  assert.equal(
    stdout,
    `mutate a.js:1-2\n${shown("Survived", 0)}${shown("NoCoverage", 1)}${shown("Timeout", 2)}` +
      '\n{"Survived":1,"NoCoverage":1,"Timeout":1,"Killed":2}\n',
  );
});

test("Stryker が失敗したら、前回のレポートを読まずに失敗にする", (t) => {
  for (const files of [
    { "stryker.conf.json": "{}" },
    {
      "stryker.conf.json": '{ "exitCode": 1 }',
      "node_modules/report.json": JSON.stringify(report({})),
    },
  ]) {
    const root = repository(t, { "a.js": lines("a();") });
    write(root, { "a.js": lines("changed();"), ...fakeStryker, ...files });
    write(root, { "reports/mutation.json": JSON.stringify(report({})) });
    const { status, stderr, config } = runStryker(root, "--", "a.js");
    assert.ok(config);
    assert.equal(status, 1);
    assert.match(stderr, /Stryker failed/);
  }
});

test("git が管理していないファイルを渡すと失敗にする", (t) => {
  const root = repository(t, { "a.js": lines("a();") });
  write(root, { "a.js": lines("changed();"), "untracked.js": lines("a();") });
  const { status, stdout, stderr } = runStryker(
    root,
    "--",
    "a.js",
    "untracked.js",
  );
  assert.equal(status, 1);
  assert.equal(stdout, "");
  assert.match(stderr, /untracked\.js/);
});

test("--base かファイルがなければ、使い方を表示して失敗にする", () => {
  for (const args of [
    ["--", "a.js"],
    ["--base", "main"],
  ]) {
    const { status, stderr } = runScript("stryker-diff.mts", args);
    assert.equal(status, 1);
    assert.match(stderr, /^usage:/);
  }
});
