// approve を判定するエージェントに渡すファイルを作る。使い方は SKILL.md の手順 1 にある。
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

type IssueRef = { number: number; url: string };
type PullRequest = {
  headRefOid: string;
  baseRefName: string;
  closingIssuesReferences: IssueRef[];
};

const { values: opts } = parseArgs({
  options: {
    pr: { type: "string" },
    out: { type: "string" },
    record: { type: "string", multiple: true, default: [] },
    requirements: { type: "string" },
  },
});
if (!opts.pr || !/^\d+$/.test(opts.pr) || !opts.out) {
  fail(
    "usage: prepare.mts --pr N --out DIR [--record ISSUE=FILE]... [--requirements FILE]",
  );
}

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}

function run(command: string, ...args: string[]): string {
  return runWithEnv({}, command, ...args);
}

function runWithEnv(
  env: Record<string, string>,
  command: string,
  ...args: string[]
): string {
  return execFileSync(command, args, {
    encoding: "utf8",
    env: { ...process.env, ...env },
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function fetchCommit(ref: string): string {
  // FETCH_HEAD は、同じ作業ツリーで動いているほかの fetch に書き換えられるので読まない
  const [commit] = run("git", "ls-remote", "origin", ref).split("\t");
  if (!commit) fail(`origin に ${ref} がない`);
  run("git", "fetch", "--quiet", "origin", ref);
  return commit;
}

function exportCommit(commit: string, dir: string): void {
  rmSync(dir, { recursive: true, force: true });
  // 作業ツリーのインデックスを書き換えないよう、一時的なインデックスを使う
  const index = `${dir}.index`;
  const env = { GIT_INDEX_FILE: index };
  runWithEnv(env, "git", "read-tree", commit);
  // 作業ツリーのサブフォルダーで実行しても、リポジトリの全体を書き出す
  runWithEnv(
    env,
    "git",
    "-C",
    repo,
    "-c",
    "core.longpaths=true",
    "checkout-index",
    "--all",
    `--prefix=${dir}/`,
  );
  rmSync(index);
}

function readRecords(
  issueNumbers: number[],
): { number: number; text: string }[] {
  return opts.record.map((arg) => {
    const [, issue, file] = /^(\d+)=(.+)$/.exec(arg) ?? [];
    if (!issue || !file)
      fail(`--record は <issue の番号>=<ファイル> で書く: ${arg}`);
    const number = Number(issue);
    if (!issueNumbers.includes(number))
      fail(
        `--record の issue ${number} は、PR ${opts.pr} が閉じる issue にない`,
      );
    return { number, text: readFileSync(file, "utf8").trim() };
  });
}

function issuesDocument(refs: IssueRef[]): string {
  const records = readRecords(refs.map((r) => r.number));
  if (refs.length === 0) {
    if (!opts.requirements)
      fail(
        `PR ${opts.pr} には閉じる issue がない。--requirements で要件を渡す`,
      );
    return `# この変更に求められていること\n\n${readFileSync(opts.requirements, "utf8").trim()}\n`;
  }
  if (opts.requirements)
    fail(
      `PR ${opts.pr} には閉じる issue があるので、--requirements は使わない`,
    );
  return refs
    .map(({ number, url }) => {
      const { title, body }: { title: string; body: string } = JSON.parse(
        run("gh", "issue", "view", url, "--json", "title,body"),
      );
      const added = records
        .filter((r) => r.number === number)
        .map((r) => `\n## この issue への記録\n\n${r.text}\n`);
      return `# issue ${number}: ${title}\n\n${body.trim()}\n${added.join("")}`;
    })
    .join("\n");
}

const repo = run("git", "rev-parse", "--show-toplevel").trim();

const pr: PullRequest = JSON.parse(
  run(
    "gh",
    "pr",
    "view",
    opts.pr,
    "--json",
    "headRefOid,baseRefName,closingIssuesReferences",
  ),
);
const issues = issuesDocument(pr.closingIssuesReferences);
const diff = run("gh", "pr", "diff", opts.pr);

const head = fetchCommit(`refs/pull/${opts.pr}/head`);
if (head !== pr.headRefOid)
  fail(
    `PR の head が ${pr.headRefOid} から ${head} に変わった。もう一度実行する`,
  );

// マージ先のブランチは PR を作ったあとに進むので、その head ではなく、gh pr diff が比べている分岐点を渡す
const base = run(
  "git",
  "merge-base",
  fetchCommit(`refs/heads/${pr.baseRefName}`),
  head,
).trim();
if (base === head) fail(`PR ${opts.pr} はマージ済みで、比べる相手がない`);

const out = resolve(opts.out).replaceAll("\\", "/");
mkdirSync(out, { recursive: true });
const issuesFile = `${out}/pr${opts.pr}-issues.md`;
const diffFile = `${out}/pr${opts.pr}.diff`;
writeFileSync(issuesFile, issues);
writeFileSync(diffFile, diff);

const headDir = `${out}/pr${opts.pr}-head`;
const baseDir = `${out}/pr${opts.pr}-base`;
exportCommit(head, headDir);
exportCommit(base, baseDir);

const values: Record<string, string> = {
  issues: issuesFile,
  diff: diffFile,
  headDir,
  baseDir,
  baseBranch: pr.baseRefName,
};
const promptFile = `${out}/pr${opts.pr}-prompt.md`;
const template = readFileSync(join(import.meta.dirname, "prompt.md"), "utf8");
writeFileSync(
  promptFile,
  template.replace(/\{\{(\w+)\}\}/g, (_, key: string) => {
    const value = values[key];
    if (value === undefined) fail(`prompt.md の {{${key}}} が不明`);
    return value;
  }),
);

console.log(`head: ${head} (${headDir})`);
console.log(`base: ${base} (${pr.baseRefName}, ${baseDir})`);
console.log(`issues: ${issuesFile}`);
console.log(`diff: ${diffFile}`);
console.log(`prompt: ${promptFile}`);
