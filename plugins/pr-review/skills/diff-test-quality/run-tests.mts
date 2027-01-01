import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export type TestResult = {
  name: string;
  label: string;
  ok: boolean;
  skipped: boolean;
};
export type TestRun = {
  timeout: boolean;
  status: number | null;
  tests: TestResult[];
};
type TapRow = Omit<TestResult, "label"> & { depth: number };
type JsonReport = {
  testResults: {
    name: string;
    assertionResults: {
      ancestorTitles: string[];
      title: string;
      status: string;
    }[];
  }[];
};
type PlaywrightSuite = {
  title: string;
  file: string;
  specs: { title: string; tests: { status: string }[] }[];
  suites?: PlaywrightSuite[];
};
type PlaywrightReport = { suites: PlaywrightSuite[] };

// node:test の TAP から末端のテストの結果を、--candidates と同じ "suite > test" の名前で返す。
function parseTap(text: string): TestResult[] {
  const rows: TapRow[] = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\s*)(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO).*)?$/.exec(line);
    if (!m) continue;
    const [, indent = "", result, name = "", directive] = m;
    rows.push({
      depth: indent.length / 4,
      name: name.replace(/\\#/g, "#"),
      ok: result === "ok",
      skipped: Boolean(directive),
    });
  }
  // node:test は suite の結果行を子の後に出す。親は後ろにある最初の浅い行で、
  // 直前の行のほうが深ければその行は最後の子なので、葉ではない。
  return rows
    .map((r, i) => {
      const names = [r.name];
      for (let j = i + 1, d = r.depth; j < rows.length && d > 0; j++) {
        const later = rows[j];
        if (later && later.depth < d) {
          names.unshift(later.name);
          d = later.depth;
        }
      }
      const name = names.join(" > ");
      return { ...r, name, label: name };
    })
    .filter((r, i, all) => {
      const previous = all[i - 1];
      return !previous || previous.depth <= r.depth;
    });
}

// claude plugin test は、ファイル名の行の下に "(pass) describe > test [1.23ms]" を並べる。
// 失敗の内容は字下げされるので行頭だけを読む。読み込めないファイルの行には時間が付かない。
function parseClaudeTest(text: string): TestResult[] {
  const tests: TestResult[] = [];
  let file: string | undefined;
  for (const line of text.split(/\r?\n/)) {
    const header = /^(\S.*\.test\.tsx?):$/.exec(line)?.[1];
    if (header) file = header.replaceAll("\\", "/");
    const m = /^\((pass|fail)\) (.*?)(?: \[\d+\.\d+ms\])?$/.exec(line);
    if (!m || file === undefined) continue;
    const [, result, name = ""] = m;
    tests.push({
      name,
      label: `${file} > ${name}`,
      ok: result === "pass",
      skipped: false,
    });
  }
  return tests;
}

// root がリンク越しでも、vitest はテストファイルを実パスで書く。
// コンテナの中で実行したテストのファイルは、ここにはないので、書かれたパスのまま使う。
function relativePath(root: string, file: string): string {
  try {
    const { native } = fs.realpathSync;
    return path.relative(native(root), native(file));
  } catch {
    return path.relative(root, file);
  }
}

// vitest と jest の JSON レポートは同じ形をしている。
function parseVitest(root: string, report: JsonReport): TestResult[] {
  return report.testResults.flatMap((f) => {
    const file = relativePath(root, f.name).replaceAll("\\", "/");
    return f.assertionResults.map((a) => {
      const name = [...a.ancestorTitles, a.title].join(" > ");
      return {
        name,
        label: `${file} > ${name}`,
        ok: a.status === "passed",
        skipped: a.status !== "passed" && a.status !== "failed",
      };
    });
  });
}

// 一番外側の suite はファイルで、内側の suite が describe。複数のプロジェクトで実行したテストは 1 つの spec にまとまっている。
function parsePlaywright({ suites }: PlaywrightReport): TestResult[] {
  function visit(suite: PlaywrightSuite, titles: string[]): TestResult[] {
    const specs = suite.specs.map((spec) => {
      // 名前のない describe の title は空文字。
      const name = [...titles, spec.title].filter(Boolean).join(" > ");
      return {
        name,
        label: `${suite.file.replaceAll("\\", "/")} > ${name}`,
        // Playwright 1.65 以前の spec.ok は、最初のプロジェクトの結果しか表さない。
        ok: spec.tests.every((t) => t.status !== "unexpected"),
        skipped: spec.tests.every((t) => t.status === "skipped"),
      };
    });
    const nested = (suite.suites ?? []).flatMap((s) =>
      visit(s, [...titles, s.title]),
    );
    return [...specs, ...nested];
  }
  return suites.flatMap((file) => visit(file, []));
}

function parseJson(root: string, text: string): TestResult[] {
  const report: JsonReport | PlaywrightReport = JSON.parse(text);
  return "suites" in report
    ? parsePlaywright(report)
    : parseVitest(root, report);
}

// 無限ループになった書き換えのテストが残らないように、シェルの子プロセスまで止める。
function killTree(child: ChildProcess): void {
  if (child.pid === undefined) return;
  if (process.platform === "win32")
    spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
  else process.kill(-child.pid, "SIGKILL");
}

// 書き換えのテストは長く続くので、PC の操作を優先させる。子プロセスは引き継ぐが、Chromium は一部を自分で戻す。
// 下げるだけにする。すでに低いときに BelowNormal にすると、Linux では権限のエラーになる。
function lowerPriority(): void {
  const { PRIORITY_BELOW_NORMAL } = os.constants.priority;
  if (os.getPriority() < PRIORITY_BELOW_NORMAL)
    os.setPriority(PRIORITY_BELOW_NORMAL);
}

// json を渡すと、テストの結果を標準出力（TAP か claude plugin test）ではなく、そのパスの vitest・jest・Playwright の JSON レポートから読む。
export async function runTests({
  command,
  root,
  json,
  timeoutMs,
  env = {},
}: {
  command: string;
  root: string;
  json: string | undefined;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}): Promise<TestRun> {
  const jsonFile = json && path.resolve(root, json);
  if (jsonFile) fs.rmSync(jsonFile, { force: true });
  lowerPriority();
  const child = spawn(command, {
    cwd: root,
    env: { ...process.env, ...env },
    shell: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", jsonFile ? "ignore" : "pipe", "ignore"],
  });
  let stdout = "";
  child.stdout
    ?.setEncoding("utf8")
    .on("data", (chunk: string) => (stdout += chunk));
  let timeout = false;
  const timer = setTimeout(() => {
    timeout = true;
    killTree(child);
  }, timeoutMs);
  const status = await new Promise<number | null>((resolve) =>
    child.on("close", resolve),
  );
  clearTimeout(timer);
  if (timeout) return { timeout, status, tests: [] };
  if (!jsonFile) {
    const tests = parseClaudeTest(stdout);
    return { timeout, status, tests: tests.length ? tests : parseTap(stdout) };
  }
  try {
    const tests = parseJson(root, fs.readFileSync(jsonFile, "utf8"));
    return { timeout, status, tests };
  } catch {
    // テストのプロセスが途中で終わり、レポートがないか、途中までしか書かれていない。
    return { timeout, status: status || 1, tests: [] };
  }
}
