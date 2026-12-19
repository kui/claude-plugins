---
name: stacked-pr
description: 「Stacked PR」「スタックして」「PR をスタックする」と言われたとき、または下の PR のブランチを base にした PR を作ろうとしたときに使う。GitHub の Stacked PRs（gh stack）で PR をつなぎ、base をつけ替えただけの PR で代わりにしない。
---

# Stacked PR

「Stacked PR」「スタックして」と言われたら、GitHub の Stacked PRs（`gh stack`）で作る。下の PR のブランチを base にしただけの PR は Stacked PR ではない。

- 手順は `gh-stack` スキルに従う。既存の PR をつなぐときは `gh stack link --base <default ブランチ> <下の PR> <上の PR>` を使う。
- 報告する前に `gh stack view --json` を実行し、すべての PR が同じ Stack に入っていることを確かめる。
- `gh stack` が使えないとき（拡張が入っていない、exit 9 でリポジトリで有効になっていない、フォーク元への PR など）は、base をつけ替えた PR で代わりにしない。理由を書いてユーザーに聞く。
- default ブランチ以外を base にした `gh pr create` / `gh pr edit --base` は実行しない。Stack にしない PR が本当に必要なら、理由を書いてユーザーにそのコマンドを実行してもらう。
