// prepare.mts を実行する node に --import で読み込ませ、gh の呼び出しだけを GH_FIXTURE の内容で答える。
// Windows の execFileSync は .cmd を実行できないので、PATH に偽の gh を置く方法は使わない。
import childProcess from "node:child_process";
import { readFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";

export type Fixture = {
  pr: {
    body: string;
    baseRefName: string;
    headRefOid: string;
    closingIssuesReferences: { number: number; url: string }[];
  };
  diff: string;
  // キーは gh issue view に渡される番号か URL
  issues: Record<string, { title: string; body: string }>;
};

const file = process.env["GH_FIXTURE"];
if (!file) throw new Error("GH_FIXTURE がない");
const fixture: Fixture = JSON.parse(readFileSync(file, "utf8"));

function pick(value: object, fields = ""): string {
  const names = fields.split(",");
  return JSON.stringify(
    Object.fromEntries(
      Object.entries(value).filter(([name]) => names.includes(name)),
    ),
  );
}

function gh(args: string[]): string {
  const [noun, verb, target = "", flag, fields] = args;
  const command = `${noun} ${verb}`;
  if (command === "pr diff" && target === "1") return fixture.diff;
  if (command === "pr view" && target === "1" && flag === "--json")
    return pick(fixture.pr, fields);
  const issue = fixture.issues[target];
  if (command === "issue view" && issue && flag === "--json")
    return pick(issue, fields);
  throw new Error(`想定していない gh の呼び出し: ${args.join(" ")}`);
}

const original = childProcess.execFileSync;
Object.assign(childProcess, {
  execFileSync: (command: string, args: string[], options: object) =>
    command === "gh" ? gh(args) : original(command, args, options),
});
syncBuiltinESMExports();
