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
  expect(result.block).not.toContain("全文にする");
});

test("一度止めたあとの応答は止めない", async ($, on) => {
  // プラグインの下で答える settings のフックは何も返さない。
  on("classic.Stop", () => ({}));
  const result = await $.classic.Stop({
    stop_hook_active: true,
    last_assistant_message: "設定は反映されているはずです。",
  });
  expect(result.block).toBeUndefined();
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
      "",
      "```",
      "可能性があります",
      "```",
    ].join("\n"),
  });
  expect(result.block).toBeUndefined();
});
