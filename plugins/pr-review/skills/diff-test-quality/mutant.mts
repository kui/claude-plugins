import { createRequire } from "node:module";
import path from "node:path";
import type { Expression, File, ParserOptions } from "@babel/parser";
import type * as schema from "mutation-testing-report-schema/api";

// スキーマでは replacement は省略できるが、Stryker は必ず書き出す。
export type Mutant = schema.MutantResult & { replacement: string };
export type Report = Omit<schema.MutationTestResult, "config" | "files"> & {
  config?: { testRunner?: string; disableBail?: boolean };
  files: Record<string, { source: string; mutants: Mutant[] }>;
};
type BabelParser = typeof import("@babel/parser");
type Plugins = NonNullable<ParserOptions["plugins"]>;
type ExpressionStatement = Extract<
  File["program"]["body"][number],
  { type: "ExpressionStatement" }
>;

// Stryker のレポートの位置は、行も列も 1 始まり。
function offset(source: string, { line, column }: schema.Position): number {
  let pos = 0;
  for (let l = 1; l < line; l++) pos = source.indexOf("\n", pos) + 1;
  return pos + column - 1;
}

export function originalCode(source: string, { location }: Mutant): string {
  return source.slice(
    offset(source, location.start),
    offset(source, location.end),
  );
}

// 構文解析器は、対象のリポジトリに入れた Stryker が依存しているものを使う。
function loadParser(root: string): BabelParser {
  const fromRoot = createRequire(path.join(root, "package.json"));
  const fromCore = createRequire(fromRoot.resolve("@stryker-mutator/core"));
  const instrumenter = fromCore.resolve("@stryker-mutator/instrumenter");
  return createRequire(instrumenter)("@babel/parser");
}

function parserPlugins(file: string): Plugins {
  return [
    /\.[cm]?jsx?$/.test(file) ? "flow" : "typescript",
    "decorators-legacy",
    ...(/\.[cm]?ts$/.test(file) ? [] : (["jsx"] as const)),
  ];
}

function isExpressionStatement(value: unknown): value is ExpressionStatement {
  return (
    typeof value === "object" &&
    value !== null &&
    "type" in value &&
    value.type === "ExpressionStatement"
  );
}

// 文の並びの中で、式から始まる文の位置。`if (x)` の直後のように、文を 1 つしか置けない場所は含まない。
function listedStatementStarts(
  parser: BabelParser,
  plugins: Plugins,
  file: string,
  source: string,
): Set<number> {
  const starts = new Set<number>();
  function visit(value: unknown): void {
    if (Array.isArray(value))
      for (const item of value)
        if (isExpressionStatement(item) && typeof item.start === "number")
          starts.add(item.start);
    if (value && typeof value === "object") Object.values(value).forEach(visit);
  }
  try {
    const options: ParserOptions = {
      sourceType: "module",
      errorRecovery: true,
      plugins,
    };
    visit(parser.parse(source, options).program.body);
  } catch (error) {
    // .vue など。セミコロンのないコードで文の先頭を書き換えたものだけ、Stryker と違う結果になりうる。
    console.warn(
      `${file} cannot be parsed as a script: ${error instanceof Error ? error.message : error}`,
    );
  }
  return starts;
}

// どこに置いても、括弧なしで 1 つのまとまりになる式。`a?.b.c` の途中やタグ付きテンプレートは、囲むと意味が変わる。
const ATOMIC =
  /^(Identifier|ThisExpression|TemplateLiteral|ArrayExpression|(String|Boolean|RegExp)Literal|(Optional)?(Member|Call)Expression)$/;

// Stryker は構文木で置き換えるので、文字列で置き換えるときは、式を括弧で囲まないと `a || b && c` のように別の式になる。
export function createMutantApplier(
  root: string,
  file: string,
  source: string,
): (mutant: Mutant) => string {
  const parser = loadParser(root);
  const plugins = parserPlugins(file);
  const starts = listedStatementStarts(parser, plugins, file, source);

  function parseExpression(replacement: string): Expression | undefined {
    try {
      return parser.parseExpression(replacement, { plugins });
    } catch {
      return undefined;
    }
  }

  return ({ location, mutatorName, replacement }) => {
    const start = offset(source, location.start);
    // ブロックの `{}` は式としても読める。`;`・`case x:`・`for (…) {…}` は式として読めない。
    const expression =
      mutatorName === "BlockStatement"
        ? undefined
        : parseExpression(replacement);
    let code = replacement;
    if (expression && !ATOMIC.test(expression.type)) code = `(${code}\n)`;
    // セミコロンのないコードで、前の行の続きとして読まれないようにする。
    if (expression && starts.has(start)) code = `;${code}`;
    return (
      source.slice(0, start) + code + source.slice(offset(source, location.end))
    );
  };
}
