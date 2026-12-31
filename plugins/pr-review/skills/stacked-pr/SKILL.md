---
name: stacked-pr
description: 「Stacked PR」「スタックして」「PR をスタックする」と言われたとき、下の PR のブランチを base にした PR を作ろうとしたとき、または Stack に入っている PR をマージするとき（`gh pr merge` が `part of a stack` で断られたときを含む）に使う。GitHub の Stacked PRs（gh stack）で PR をつなぎ、base をつけ替えただけの PR で代わりにしない。
---

# Stacked PR

「Stacked PR」「スタックして」と言われたら、GitHub の Stacked PRs（`gh stack`）で作る。下の PR のブランチを base にしただけの PR は Stacked PR ではない。

- 手順は `gh-stack` スキルに従う。既存の PR をつなぐときは `gh stack link --base <default ブランチ> <下の PR> <上の PR>` を使う。
- 報告する前に `gh stack view --json` を実行し、すべての PR が同じ Stack に入っていることを確かめる。
- `gh stack` が使えないとき（拡張が入っていない、exit 9 でリポジトリで有効になっていない、フォーク元への PR など）は、base をつけ替えた PR で代わりにしない。理由を書いてユーザーに聞く。
- default ブランチ以外を base にした `gh pr create` / `gh pr edit --base` は実行しない。Stack にしない PR が本当に必要なら、理由を書いてユーザーにそのコマンドを実行してもらう。

## マージする

マージする前に、その PR が Stack に入っているかを `gh api repos/<owner>/<repo>/pulls/<PR 番号> --jq .stack` で調べる。`null` なら入っていない。入っていれば、`number` が Stack の番号、`position` が下から何番目か（1 が一番下。マージ済みの PR も数える）、`size` が Stack の PR の数。

Stack に入っている PR は `gh pr merge` でマージできない（`This pull request is part of a stack and must be merged using the asynchronous merge REST API` で断られる）。`gh stack merge <PR 番号> --yes <方法のフラグ>` でマージする。`<方法のフラグ>` は、`--merge`・`--squash`・`--rebase` のうち、リポジトリで許可されている方法のもの。

- 指定した PR と、その下の未マージの PR がまとめてマージされる。1 つでもマージできなければ、どれもマージされない。ユーザーが頼んでいない PR が含まれるときは、マージする前に聞く。
- 引数の数字は、先に Stack の番号として扱われ、その番号の Stack がなければ PR の番号になる（gh-stack v0.3.0 の `gh stack merge --help`）。Stack の番号を渡すと、その Stack の未マージの PR が全部マージされる。
- `<方法のフラグ>` を指定しないと、前回の方法になる。base ブランチが merge queue を使うときは、指定は無視される。
- `gh stack merge` が先に調べるのは、PR が open で draft でないことだけ。まとめてマージされる全部の PR の CI の成功を、自分で確かめてから実行する。
- まとめてマージされる PR の中で、下のブランチに、その上のブランチに入っていないコミットがあると、マージできない。先に `gh stack rebase` と `gh stack push` を実行する。
- 実行したあと、まとめてマージされる全部の PR が `MERGED` になったことを `gh pr view <PR 番号> --json state` で確かめる。

### 上に未マージの PR が残るとき

下の PR だけをマージすると、GitHub が、残った一番下の PR のマージ先を Stack の base ブランチに付け替え、残った PR のブランチを作り直す（マージコミットでマージしても作り直される）。差分の内容が同じでもコミットは変わるので、そのブランチを持っているセッションは、手元のブランチを合わせる必要がある。

1. マージを実行するセッションは、マージする前に、残る PR（指定する PR より上の未マージの PR）を `gh pr list --state open --base <指定する PR のブランチ> --json number` で下から順にたどり、それぞれのブランチ名と head を `gh pr view <PR 番号> --json headRefName,headRefOid` で控える。
2. マージを実行したセッションは、マージしたあと、残る PR の head が変わったことを同じコマンドで確かめる。CI の結果は、新しい head のものを確かめ直す。
3. マージを実行したセッションは、head が変わったのを確かめた直後に、残る PR のブランチを持っているセッション（その PR を作った子セッションなど。`mcp__ccd_session_mgmt__list_sessions` のブランチ名で探す）に `SendMessage` で知らせる。内容は、PR 番号、ブランチ名、作り直される前の head、次の項目の手順。自分がそのブランチを持っているときは、自分で次の項目を行う。
4. 知らせを受けたセッションは、ブランチをチェックアウトしている worktree で、未コミットの変更をコミットしてから次を実行する。手元だけのコミットは作り直されたブランチの上に載せ直され、なければ作り直されたブランチと同じになる。これより前に、そのブランチを push しない。

   ```bash
   git fetch origin
   git rebase --onto origin/<ブランチ> <作り直される前の head> <ブランチ>
   ```
