import type { Register } from "claude-code";

const HEDGES = [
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
];

// コード、引用、かぎ括弧の中の語は応答の主張ではなく言及なので数えない。
// 直した応答では指摘された文を `>` で引用するので、引用を数えないことで同じ語でまた止まらない。
function prose(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/`[^`\n]*`/g, " ")
    .replace(/^>.*$/gm, " ")
    .replace(/「[^」\n]*」/g, " ");
}

export function findHedges(reply: string): string[] {
  const p = prose(reply);
  return HEDGES.filter((h) => p.includes(h));
}

export function blockReason(found: readonly string[]): string {
  return [
    `応答に推測・未確認の言い回しがある（${found.join("、")}）。`,
    "それぞれについて、ファイルを読む・grep する・コマンドを実行するなどで今ここで確かめられないか見直し、確かめられるものは確かめること。",
    "前に試して止まった結果は、その後に状態が変わりうる（ログイン、CI、リモートなど）ので根拠にせず、このターンでもう一度実行すること。",
    "費用・外部への影響・取り消せない操作・権限でユーザーの明示が必要なものは確かめずに残してよいが、その場合は試したことと止まった理由を書く。「試したこと」に書けるのは、この指摘のあとに実行したコマンドだけ。",
    "直した応答では、直前の応答の全文を繰り返さない。直す箇所ごとに、直前の応答の該当する文を `>` の引用で示し、そのすぐ後に修正後の文を書く。言い回しを変えるだけの修正はしないこと。",
    "見直した結果、直前の応答に直す所がなければ（本当に確かめようがない推測だけが残る場合を含む）、「変更なし」とだけ返す。",
  ].join("");
}

export const register: Register = (on) => {
  on("classic.Stop", async (_$, e, next) => {
    const result = await next(e);
    // 一度止めたあとの応答は止めない。止め続けるとターンが終わらない。
    if (e.stop_hook_active || result.block !== undefined) return result;
    const found = findHedges(e.last_assistant_message ?? "");
    if (found.length === 0) return result;
    return { ...result, block: blockReason(found) };
  });
};
