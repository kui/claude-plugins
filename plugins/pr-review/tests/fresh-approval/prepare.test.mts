import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { test, type TestContext } from "node:test";
import { fileURLToPath } from "node:url";
import {
  cleanEnv,
  type Files,
  tempDir,
  write,
} from "../diff-test-quality/helpers.mts";
import type { Fixture } from "./fake-gh.mts";

const script = fileURLToPath(
  new URL("../../skills/fresh-approval/prepare.mts", import.meta.url),
);
const fakeGh = new URL("./fake-gh.mts", import.meta.url).href;

const issueUrl = (number: number) =>
  `https://github.com/owner/repo/issues/${number}`;
const issue = (number: number) => ({
  title: `title ${number}`,
  body: `body ${number}\n`,
});

// 閉じる issue と PR の説明を決めた PR 1 に、引数のファイルを置いて prepare.mts を実行する。
function prepare(
  t: TestContext,
  pr: { closing?: number[]; body?: string },
  args: string[] = [],
  files: Files = {},
) {
  const dir = tempDir(t, files);
  const root = path.join(dir, "repo");
  const origin = path.join(dir, "origin.git");
  const git = (...gitArgs: string[]) =>
    execFileSync("git", ["-C", root, ...gitArgs], {
      env: cleanEnv,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();
  const commit = (text: string) => {
    write(root, { "a.txt": text });
    git("add", "--all");
    git("commit", "--quiet", "--message", "test");
  };
  fs.mkdirSync(root);
  git("init", "--quiet", "--initial-branch=main");
  git("init", "--quiet", "--bare", origin);
  git("remote", "add", "origin", origin);
  commit("before\n");
  git("push", "--quiet", "origin", "HEAD:refs/heads/main");
  commit("after\n");
  git("push", "--quiet", "origin", "HEAD:refs/pull/1/head");

  const closing = pr.closing ?? [];
  const fixture: Fixture = {
    pr: {
      body: pr.body ?? "",
      baseRefName: "main",
      headRefOid: git("rev-parse", "HEAD"),
      closingIssuesReferences: closing.map((number) => ({
        number,
        url: issueUrl(number),
      })),
    },
    diff: "the diff\n",
    issues: Object.fromEntries(
      [1, 2, 3, 12].flatMap((number) => [
        [String(number), issue(number)],
        [issueUrl(number), issue(number)],
      ]),
    ),
  };
  write(dir, { "gh.json": JSON.stringify(fixture) });
  const { status, stderr } = spawnSync(
    process.execPath,
    ["--import", fakeGh, script, "--pr", "1", "--out", "../out", ...args],
    {
      cwd: root,
      encoding: "utf8",
      env: { ...cleanEnv, GH_FIXTURE: path.join(dir, "gh.json") },
    },
  );
  const out = path.join(dir, "out");
  return {
    status,
    stderr,
    out,
    read: (name: string) => fs.readFileSync(path.join(out, name), "utf8"),
  };
}

type Result = ReturnType<typeof prepare>;

function assertIssues(result: Result, expected: string): void {
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.read("pr1-issues.md"), expected);
}

function assertFails(result: Result, message: RegExp): void {
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, message);
  assert.ok(!fs.existsSync(result.out), "止まったのにファイルを書いた");
}

const requirements = ["--requirements", "../req.md"];
const files = {
  "req.md": "\nthe requirements\n\n",
  "a.md": "policy a\n",
  "b.md": "policy b\n",
};
const requirementsSection =
  "# この変更に求められていること\n\nthe requirements\n";

test("閉じる issue の内容と、差分・前後のファイル・指示文を書き出す", (t) => {
  const result = prepare(t, { closing: [1, 2] });
  assertIssues(
    result,
    "# issue 1: title 1\n\nbody 1\n\n# issue 2: title 2\n\nbody 2\n",
  );
  assert.equal(result.read("pr1.diff"), "the diff\n");
  assert.equal(result.read("pr1-base/a.txt"), "before\n");
  assert.equal(result.read("pr1-head/a.txt"), "after\n");
  const prompt = result.read("pr1-prompt.md");
  assert.ok(prompt.includes("/out/pr1-issues.md"));
  assert.ok(!prompt.includes("{{"));
});

test("閉じる issue があっても、--requirements を issue の内容のあとに足す", (t) => {
  assertIssues(
    prepare(t, { closing: [1] }, requirements, files),
    `# issue 1: title 1\n\nbody 1\n\n${requirementsSection}`,
  );
});

test("閉じる issue がなければ、--requirements だけを書く", (t) => {
  assertIssues(prepare(t, {}, requirements, files), requirementsSection);
});

test("閉じる issue も --requirements もなければ止まる", (t) => {
  assertFails(
    prepare(t, { body: "Refs #2" }),
    /閉じる issue がない。--requirements で要件を渡す/,
  );
});

test("--record を、番号が合う閉じる issue の本文のあとに足す", (t) => {
  const args = ["--record", "2=../a.md", "--record", "2=../b.md"];
  const record = (text: string) => `\n## この issue への記録\n\n${text}\n`;
  // 同じ issue が Refs にもあっても、二重に書かない
  const pr = { closing: [1, 2], body: "Closes #1\nCloses #2\nRefs #2" };
  assertIssues(
    prepare(t, pr, args, files),
    `# issue 1: title 1\n\nbody 1\n\n# issue 2: title 2\n\nbody 2\n${record("policy a")}${record("policy b")}`,
  );
});

test("Refs の issue の --record を、本文は入れずに、閉じる issue と要件の間に足す", (t) => {
  // --record のない Refs の issue 3 と、2 回書いた Refs #12 も混ぜる
  const pr = {
    closing: [1],
    body: "Closes #1\r\nRefs #3\r\n- Refs #12：手順 2\r\n\r\nRefs #12",
  };
  const records = ["--record", "12=../a.md", "--record", "12=../b.md"];
  const args = [...records, ...requirements];
  assertIssues(
    prepare(t, pr, args, files),
    `# issue 1: title 1\n\nbody 1\n\n# issue 12: title 12（一部の手順だけ）\n\n## この issue への記録\n\npolicy a\n\n## この issue への記録\n\npolicy b\n\n${requirementsSection}`,
  );
});

test("閉じる issue がなくても、Refs の issue の --record を足す", (t) => {
  const args = ["--record", "2=../a.md", ...requirements];
  assertIssues(
    prepare(t, { body: "Refs #2" }, args, files),
    `# issue 2: title 2（一部の手順だけ）\n\n## この issue への記録\n\npolicy a\n\n${requirementsSection}`,
  );
});

test("Refs の issue の --record だけで、担当した手順がなければ止まる", (t) => {
  const pr = { closing: [1], body: "Refs #2" };
  assertFails(
    prepare(t, pr, ["--record", "2=../a.md"], files),
    /issue 2 は一部の手順だけを直すので、--requirements/,
  );
});

test("閉じる issue にも Refs にもない番号の --record を断る", (t) => {
  // 説明に番号だけがある issue 3 と、Refs #12 の一部に一致する 1 と 2
  const pr = { body: "Refs #12\nDepends on #3\nXRefs #3" };
  for (const number of [1, 2, 3]) {
    const args = ["--record", `${number}=../a.md`, ...requirements];
    assertFails(
      prepare(t, pr, args, files),
      new RegExp(`--record の issue ${number} は、PR 1 が閉じる issue にも`),
    );
  }
});
