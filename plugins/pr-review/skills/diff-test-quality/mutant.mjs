import { createRequire } from "node:module";
import path from "node:path";

// Stryker のレポートの位置は、行も列も 1 始まり。
function offset(source, { line, column }) {
  let pos = 0;
  for (let l = 1; l < line; l++) pos = source.indexOf("\n", pos) + 1;
  return pos + column - 1;
}

export function originalCode(source, { location }) {
  return source.slice(
    offset(source, location.start),
    offset(source, location.end),
  );
}

// 構文解析器は、対象のリポジトリに入れた Stryker が依存しているものを使う。
function loadParser(root) {
  const fromRoot = createRequire(path.join(root, "package.json"));
  const fromCore = createRequire(fromRoot.resolve("@stryker-mutator/core"));
  const instrumenter = fromCore.resolve("@stryker-mutator/instrumenter");
  return createRequire(instrumenter)("@babel/parser");
}

function parserPlugins(file) {
  return [
    /\.[cm]?jsx?$/.test(file) ? "flow" : "typescript",
    "decorators-legacy",
    ...(/\.[cm]?ts$/.test(file) ? [] : ["jsx"]),
  ];
}

// 文の並びの中で、式から始まる文の位置。`if (x)` の直後のように、文を 1 つしか置けない場所は含まない。
function listedStatementStarts(parser, plugins, file, source) {
  const starts = new Set();
  function visit(value) {
    if (Array.isArray(value))
      for (const item of value)
        if (item?.type === "ExpressionStatement") starts.add(item.start);
    if (value && typeof value === "object") Object.values(value).forEach(visit);
  }
  try {
    const options = { sourceType: "module", errorRecovery: true, plugins };
    visit(parser.parse(source, options).program.body);
  } catch (error) {
    // .vue など。セミコロンのないコードで文の先頭を書き換えたものだけ、Stryker と違う結果になりうる。
    console.warn(`${file} cannot be parsed as a script: ${error.message}`);
  }
  return starts;
}

// どこに置いても、括弧なしで 1 つのまとまりになる式。`a?.b.c` の途中やタグ付きテンプレートは、囲むと意味が変わる。
const ATOMIC =
  /^(Identifier|ThisExpression|TemplateLiteral|ArrayExpression|(String|Boolean|RegExp)Literal|(Optional)?(Member|Call)Expression)$/;

// Stryker は構文木で置き換えるので、文字列で置き換えるときは、式を括弧で囲まないと `a || b && c` のように別の式になる。
export function createMutantApplier(root, file, source) {
  const parser = loadParser(root);
  const plugins = parserPlugins(file);
  const starts = listedStatementStarts(parser, plugins, file, source);

  function parseExpression(replacement) {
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
