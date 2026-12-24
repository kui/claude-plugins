// approve を判定するエージェントに渡すファイル（差分、issue、モデルごとの指示文）を作り、PR の head のコミットをローカルに取得する。
// 指示文は、同じフォルダーの prompt.md の {{…}} を埋めて作る。PR と issue には書き込まない。
//
// 使い方（対象のリポジトリの作業ツリーの中で実行する）:
//   node prepare.mjs --pr <番号> --out <出力先> --models <モデル>[,<モデル>...] \
//     [--record <issue の番号>=<ファイル>]... [--requirements <ファイル>]
// --record は、ファイルの中身を、その issue の本文のあとに「この issue への記録」として足す。
// --requirements は、閉じる issue がない PR で、issue の代わりに渡す要件のファイル。
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";

const { values: opts } = parseArgs({
  options: {
    pr: { type: "string" },
    out: { type: "string" },
    models: { type: "string" },
    record: { type: "string", multiple: true, default: [] },
    requirements: { type: "string" },
  },
});
const models = (opts.models ?? "").split(",").map((m) => m.trim());
if (!/^\d+$/.test(opts.pr ?? "") || !opts.out || !models.every(isModelName)) {
  fail(
    "usage: prepare.mjs --pr N --out DIR --models M[,M...] [--record ISSUE=FILE]... [--requirements FILE]",
  );
}

function isModelName(name) {
  return /^[\w.-]+$/.test(name);
}

function fail(message) {
  console.error(message);
  process.exit(1);
}

function run(command, ...args) {
  return execFileSync(command, args, {
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
}

function fetchCommit(ref) {
  run("git", "fetch", "--quiet", "origin", ref);
  return run("git", "rev-parse", "FETCH_HEAD").trim();
}

function readRecords(issueNumbers) {
  return opts.record.map((arg) => {
    const m = /^(\d+)=(.+)$/.exec(arg);
    if (!m) fail(`--record は <issue の番号>=<ファイル> で書く: ${arg}`);
    const number = Number(m[1]);
    if (!issueNumbers.includes(number))
      fail(
        `--record の issue ${number} は、PR ${opts.pr} が閉じる issue にない`,
      );
    return { number, text: readFileSync(m[2], "utf8").trim() };
  });
}

function issuesDocument(refs) {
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
      const { title, body } = JSON.parse(
        run("gh", "issue", "view", url, "--json", "title,body"),
      );
      const added = records
        .filter((r) => r.number === number)
        .map((r) => `\n## この issue への記録\n\n${r.text}\n`);
      return `# issue ${number}: ${title}\n\n${body.trim()}\n${added.join("")}`;
    })
    .join("\n");
}

const pr = JSON.parse(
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

const head = fetchCommit(`pull/${opts.pr}/head`);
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

const template = readFileSync(join(import.meta.dirname, "prompt.md"), "utf8");
const repo = run("git", "rev-parse", "--show-toplevel").trim();

console.log(`head: ${head}`);
console.log(`base: ${base} (${pr.baseRefName})`);
console.log(`issues: ${issuesFile}`);
console.log(`diff: ${diffFile}`);
for (const [i, model] of models.entries()) {
  // 同じモデルを effort を変えて 2 つ使う設定でも、ファイルと書き出し先を分ける
  const name = models.indexOf(model) === i ? model : `${model}-${i + 1}`;
  const values = {
    issues: issuesFile,
    diff: diffFile,
    repo,
    head,
    base,
    baseBranch: pr.baseRefName,
    worktree: `${out}/approve-${opts.pr}-${name}`,
  };
  const promptFile = `${out}/prompt-${opts.pr}-${name}.md`;
  writeFileSync(
    promptFile,
    template.replace(/\{\{(\w+)\}\}/g, (_, key) => {
      if (values[key] === undefined) fail(`prompt.md の {{${key}}} が不明`);
      return values[key];
    }),
  );
  console.log(`prompt (${model}): ${promptFile}`);
}
