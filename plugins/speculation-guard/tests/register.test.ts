import { expect, test } from "claude-code/testing";

test("推測の言い回しがあると、引用と修正後の文で直すよう止める", async ($, on) => {
  // プラグインの下で答える settings のフックは何も返さない。
  on("classic.Stop", () => ({}));
  const result = await $.classic.Stop({
    stop_hook_active: false,
    last_assistant_message: "設定は反映されているはずです。",
  });
  expect(result.block).toContain("はずです");
  expect(result.block).toContain("`>` の引用");
  expect(result.block).toContain("全文を繰り返さない");
});

// HEDGES を import すると語を消しても成功するので、期待する語はここに書く。
for (const word of [
  "かもしれません",
  "かもしれない",
  "可能性があります",
  "可能性がある",
  "と考えられます",
  "と思われます",
  "はずです",
  "未確認",
  "確かめていません",
  "確かめられていません",
  "確認していません",
  "確認できていません",
  "試していません",
]) {
  test(`「${word}」を含む応答を止める`, async ($, on) => {
    // プラグインの下で答える settings のフックは何も返さない。
    on("classic.Stop", () => ({}));
    const result = await $.classic.Stop({
      stop_hook_active: false,
      last_assistant_message: `設定の反映は${word}。`,
    });
    // 「未確認」は理由の固定の文にもあるので、見つけた語の一覧の括弧ごと確かめる。
    expect(result.block).toContain(`（${word}）`);
  });
}

test("一度止めたあとの応答は止めない", async ($, on) => {
  // プラグインの下で答える settings のフックは何も返さない。
  on("classic.Stop", () => ({}));
  const result = await $.classic.Stop({
    stop_hook_active: true,
    last_assistant_message: "設定は反映されているはずです。",
  });
  expect(result.block).toBeUndefined();
});

test("下のフックが止めたときは、その理由を上書きしない", async ($, on) => {
  on("classic.Stop", () => ({ block: "別の理由" }));
  const result = await $.classic.Stop({
    stop_hook_active: false,
    last_assistant_message: "設定は反映されているはずです。",
  });
  expect(result.block).toBe("別の理由");
});

test("コード・引用・かぎ括弧の中の語では止めない", async ($, on) => {
  // プラグインの下で答える settings のフックは何も返さない。
  on("classic.Stop", () => ({}));
  const result = await $.classic.Stop({
    stop_hook_active: false,
    last_assistant_message: [
      "> 設定は反映されているはずです。",
      "",
      "`/reload-plugins` を実行して反映を確かめました。「未確認」と書いた所はありません。",
      "検索した語は `と思われます` です。",
      "",
      "```",
      "可能性があります",
      "```",
    ].join("\n"),
  });
  expect(result.block).toBeUndefined();
});
