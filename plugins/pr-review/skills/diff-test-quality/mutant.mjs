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

// 元のコードと結合の強さが同じか、より強い式にしかならない書き換え。代入の文を囲むと、
// セミコロンのないコードで前の行の関数呼び出しになり、タグ付きテンプレートを囲むと普通の呼び出しになる。
const NEVER_WRAP = ["AssignmentOperator", "UpdateOperator", "StringLiteral"];

// Stryker は構文木で置き換えるので、文字列で置き換えるときは、式を括弧で囲まないと `a || b && c` のように別の式になる。
export function applyMutant(source, mutant) {
  const { location, mutatorName, replacement } = mutant;
  const isStatement = /^(\{|case\b|default:|for\b)/.test(replacement);
  const code =
    isStatement || NEVER_WRAP.includes(mutatorName)
      ? replacement
      : `(${replacement})`;
  return (
    source.slice(0, offset(source, location.start)) +
    code +
    source.slice(offset(source, location.end))
  );
}
