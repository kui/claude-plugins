import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";
import vm from "node:vm";
import {
  createMutantApplier,
  originalCode,
} from "../../skills/diff-test-quality/mutant.mts";
import { tempDir } from "./helpers.mts";
import { fakeInstrumenter, mark } from "./mutants.mts";

function apply(
  t: TestContext,
  marked: string,
  replacement: string,
  { file = "a.js", mutatorName = "Test" } = {},
): string {
  const { source, mutant } = mark(marked, replacement, { mutatorName });
  const root = tempDir(t, fakeInstrumenter());
  return createMutantApplier(root, file, source)(mutant);
}

// 書き換えたコードを実行し、変数 out の値を返す。
function evaluate(code: string, variables: object = {}): unknown {
  const context = vm.createContext({ out: undefined, ...variables });
  vm.runInContext(code, context);
  return context["out"];
}

test("originalCode は、行も列も 1 始まりの位置で元のコードを切り出す", () => {
  for (const eol of ["\n", "\r\n"]) {
    const { source, mutant } = mark(
      ["«first", "second", "  x» + y", ""].join(eol),
      "",
    );
    assert.equal(
      originalCode(source, mutant),
      ["first", "second", "  x"].join(eol),
    );
  }
});

test("優先順位の低い式は、まわりの式に分解されないように囲む", (t) => {
  const code = apply(t, "out = «a && b» && c", "a || b");
  assert.equal(evaluate(code, { a: true, b: false, c: false }), false);
});

test("行コメントで終わる式を囲んでも、閉じ括弧がコメントに入らない", (t) => {
  const code = apply(t, "out = «a && b» && c", "a || b // note");
  assert.equal(evaluate(code, { a: true, b: false, c: false }), false);
});

test("optional chaining の途中は囲まず、後ろのプロパティまで短絡させる", (t) => {
  const code = apply(t, "out = «a?.b()».c", "a?.b");
  assert.equal(evaluate(code, { a: undefined }), undefined);
});

test("タグ付きテンプレートの中身は囲まず、タグの呼び出しのまま残す", (t) => {
  const code = apply(t, "out = tag«`x`»", "``");
  const isTagged = (strings: unknown) => typeof strings === "object";
  assert.equal(evaluate(code, { tag: isTagged }), true);
});

test("ブロックの {} は、オブジェクトの式として囲まない", (t) => {
  const code = apply(t, "function f() «{ return 1 }»\nout = f()", "{}", {
    mutatorName: "BlockStatement",
  });
  assert.equal(evaluate(code), undefined);
});

test("式として読めない case は囲まない", (t) => {
  const code = apply(
    t,
    "switch (1) { «case 1: out = 1; break;» default: out = 2 }",
    "case 1:",
  );
  assert.equal(evaluate(code), 2);
});

test("セミコロンのないコードでも、前の行の続きとして読まれない", (t) => {
  const code = apply(t, "const s = 'x'\n«a || go()»", "a && go()");
  assert.equal(evaluate(code, { a: false, go: () => 1 }), undefined);
});

test("文を 1 つしか置けない場所では、空文を足して else を切り離さない", (t) => {
  const code = apply(
    t,
    "if (a)\n  «a || go()»\nelse out = 2",
    "a && (out = 1)",
  );
  assert.equal(evaluate(code, { a: true, go: () => 1 }), 1);
});

test("ファイルの種類に合う構文で、置き換える式を読む", (t) => {
  const withoutSpace = (code: string) => code.replace(/\s/g, "");
  for (const [file, replacement] of [
    ["a.ts", "<number>a || b"],
    ["a.mts", "<number>a || b"],
    ["a.tsx", "(a as number) || <b />"],
    ["a.js", "(a: number) || <b />"],
  ] as const) {
    const code = apply(t, "out = «a» && c", replacement, { file });
    assert.equal(
      withoutSpace(code),
      withoutSpace(`out = (${replacement}) && c`),
      file,
    );
  }
});

test("デコレーターのあるファイルでも、文の先頭を見分ける", (t) => {
  const code = apply(t, "@d class A {}\n«a || b»", "a && b", { file: "a.ts" });
  assert.match(code, /\n;\(a && b\s*\)$/);
});

test("スクリプトとして読めないファイルは、警告を出して置き換えを続ける", (t) => {
  const warn = t.mock.method(console, "warn", () => {});
  const code = apply(
    t,
    "<script>\nout = «a && b» && c\n</script>\n<p>{{ }</p>",
    "a || b",
    { file: "a.vue" },
  );
  assert.match(code, /out = \(a \|\| b\s*\) && c/);
  assert.match(String(warn.mock.calls[0]?.arguments[0]), /^a\.vue cannot be/);
});
