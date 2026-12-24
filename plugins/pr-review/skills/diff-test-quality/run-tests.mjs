import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

// node:test の TAP から末端のテストの結果を、--candidates と同じ "suite > test" の名前で返す。
function parseTap(text) {
  const rows = [];
  for (const line of text.split(/\r?\n/)) {
    const m = /^(\s*)(not ok|ok) \d+ - (.*?)(?: # (SKIP|TODO).*)?$/.exec(line);
    if (m)
      rows.push({
        depth: m[1].length / 4,
        name: m[3].replace(/\\#/g, "#"),
        ok: m[2] === "ok",
        skipped: Boolean(m[4]),
      });
  }
  // node:test は suite の結果行を子の後に出す。親は後ろにある最初の浅い行で、
  // 直前の行のほうが深ければその行は最後の子なので、葉ではない。
  return rows
    .map((r, i) => {
      const names = [r.name];
      for (let j = i + 1, d = r.depth; j < rows.length && d > 0; j++)
        if (rows[j].depth < d) {
          names.unshift(rows[j].name);
          d = rows[j].depth;
        }
      const name = names.join(" > ");
      return { ...r, name, label: name };
    })
    .filter((r, i, all) => i === 0 || all[i - 1].depth <= r.depth);
}

// vitest と jest の JSON レポートは同じ形をしている。
function parseJson(root, text) {
  return JSON.parse(text).testResults.flatMap((f) => {
    const file = path.relative(root, f.name).replaceAll("\\", "/");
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

// 無限ループになった書き換えのテストが残らないように、シェルの子プロセスまで止める。
function killTree(child) {
  if (process.platform === "win32")
    spawnSync("taskkill", ["/T", "/F", "/PID", String(child.pid)]);
  else process.kill(-child.pid, "SIGKILL");
}

// json を渡すと、テストの結果を標準出力の TAP ではなく、そのパスの vitest・jest の JSON レポートから読む。
export async function runTests({ command, root, json, timeoutMs }) {
  const jsonFile = json && path.resolve(root, json);
  if (jsonFile) fs.rmSync(jsonFile, { force: true });
  const child = spawn(command, {
    cwd: root,
    shell: true,
    detached: process.platform !== "win32",
    stdio: ["ignore", jsonFile ? "ignore" : "pipe", "ignore"],
  });
  let stdout = "";
  child.stdout?.setEncoding("utf8").on("data", (chunk) => (stdout += chunk));
  let timeout = false;
  const timer = setTimeout(() => {
    timeout = true;
    killTree(child);
  }, timeoutMs);
  const status = await new Promise((resolve) => child.on("close", resolve));
  clearTimeout(timer);
  if (timeout) return { timeout, status, tests: [] };
  if (!jsonFile) return { timeout, status, tests: parseTap(stdout) };
  try {
    const tests = parseJson(root, fs.readFileSync(jsonFile, "utf8"));
    return { timeout, status, tests };
  } catch {
    // テストのプロセスが途中で終わり、レポートがないか、途中までしか書かれていない。
    return { timeout, status: status || 1, tests: [] };
  }
}
