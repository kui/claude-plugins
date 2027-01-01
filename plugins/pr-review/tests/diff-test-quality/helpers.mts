import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { TestContext } from "node:test";
import { fileURLToPath } from "node:url";

const skillDir = fileURLToPath(
  new URL("../../skills/diff-test-quality/", import.meta.url),
);

// 実行する人の git の設定（改行、署名、hooks など）と、外側の node:test の環境変数を引き継がない。
const inherited = Object.entries(process.env).filter(
  ([name]) => !/^(GIT_|NODE_TEST_CONTEXT$|NODE_OPTIONS$)/i.test(name),
);
export const cleanEnv: NodeJS.ProcessEnv = {
  ...Object.fromEntries(inherited),
  GIT_CONFIG_NOSYSTEM: "1",
  // Windows の git は、os.devNull が表すデバイスのパスを開けない。
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_AUTHOR_NAME: "test",
  GIT_AUTHOR_EMAIL: "test@example.com",
  GIT_COMMITTER_NAME: "test",
  GIT_COMMITTER_EMAIL: "test@example.com",
};

export type Files = Record<string, string>;

export function write(dir: string, files: Files): void {
  for (const [name, text] of Object.entries(files)) {
    const file = path.join(dir, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
}

export function tempDir(t: TestContext, files: Files = {}): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "diff-test-quality-"));
  // Windows では、終わった直後のプロセスがファイルをつかんでいることがある。
  t.after(() =>
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10 }),
  );
  write(dir, files);
  return dir;
}

export function runScript(
  script: string,
  args: string[],
  env: NodeJS.ProcessEnv = {},
  cwd?: string,
): { status: number | null; stdout: string; stderr: string } {
  return spawnSync(process.execPath, [path.join(skillDir, script), ...args], {
    encoding: "utf8",
    env: { ...cleanEnv, ...env },
    cwd,
  });
}

// シェルに渡す、いま動いている node でファイルを実行するコマンド。
export const nodeCommand = (...args: string[]) =>
  [`"${process.execPath}"`, ...args].join(" ");
