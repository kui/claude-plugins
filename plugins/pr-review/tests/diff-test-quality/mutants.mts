import { fileURLToPath } from "node:url";
import type { Mutant, Report } from "../../skills/diff-test-quality/mutant.mts";
import type { Files } from "./helpers.mts";

type Position = { line: number; column: number };

function position(source: string, offset: number): Position {
  const lines = source.slice(0, offset).split("\n");
  return { line: lines.length, column: (lines.at(-1) ?? "").length + 1 };
}

// 書き換える範囲を « » で囲んだコードから、印のないソースと、その範囲を指す書き換えを作る。
export function mark(
  marked: string,
  replacement: string,
  rest: Partial<Mutant> = {},
): { source: string; mutant: Mutant } {
  const start = marked.indexOf("«");
  const end = marked.indexOf("»") - 1;
  const source = marked.replace(/[«»]/g, "");
  return {
    source,
    mutant: {
      id: "0",
      mutatorName: "Test",
      status: "Killed",
      replacement,
      location: {
        start: position(source, start),
        end: position(source, end),
      },
      ...rest,
    },
  };
}

export const report = (
  files: Report["files"],
  rest: Partial<Report> = {},
): Report => ({
  schemaVersion: "2",
  thresholds: { high: 80, low: 60 },
  files,
  ...rest,
});

// Stryker と同じ依存の形（core → instrumenter → @babel/parser）で、構文解析器だけを本物につなぐ。
export function fakeInstrumenter(): Files {
  const core = "node_modules/@stryker-mutator/core";
  const instrumenter = `${core}/node_modules/@stryker-mutator/instrumenter`;
  const parser = fileURLToPath(import.meta.resolve("@babel/parser"));
  return {
    [`${core}/index.js`]: "",
    [`${instrumenter}/index.js`]: "",
    [`${instrumenter}/node_modules/@babel/parser/index.js`]: `module.exports = require(${JSON.stringify(parser)});`,
  };
}
