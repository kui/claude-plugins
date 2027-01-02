# claude-plugins

Claude Code で使うファイルをまとめたリポジトリです。自作のプラグインのマーケットプレイスと、`~/.claude/CLAUDE.md` から読み込むグローバルな指示があります。

## グローバルな指示

`instructions/global.md` は、どのプロジェクトでも読み込む指示です。このリポジトリを `~/claude-plugins` に clone し、`~/.claude/CLAUDE.md` に次の 1 行を書きます。

```
@~/claude-plugins/instructions/global.md
```

その環境でだけ使う指示は、この行の下に書き足します。

## インストール

ターミナルの Claude Code のプロンプトで実行します（`kui-plugins` マーケットプレイスの追加を聞かれたら `y`、スコープは user を選びます）。

```
/plugin install session-questions --marketplace kui/claude-plugins
```

シェルからは次のコマンドです。

```
claude plugin install session-questions --marketplace kui/claude-plugins
```

デスクトップアプリでは `/plugin` が使えません。プロンプト入力欄の横の「+」から「Plugins」を開き、「Add marketplace」で `kui/claude-plugins` を追加してから「Add plugin」で追加します。

### デスクトップアプリの SSH 接続で使う

デスクトップアプリは、手元に入れたプラグインを接続先にコピーして使います。手元か接続先のどちらかが Windows だと、コピーから `hooks/` が外されるので、mod は動きません（[公式ドキュメント](https://code.claude.com/docs/en/desktop)、[anthropics/claude-code#83643](https://github.com/anthropics/claude-code/issues/83643)）。このコピーは、接続先にインストールした同じ名前のプラグインより優先されます。

接続先で使うには、次のようにします。

1. 接続先のシェルで、プラグインをインストールします。デスクトップアプリが接続先に入れる Claude Code は PATH にないので、`claude` が見つからなければ先に Claude Code を接続先にインストールします。

   ```
   claude plugin install session-questions --marketplace kui/claude-plugins
   ```

2. 接続先の `~/.claude/settings.json` の `enabledPlugins` に `"<プラグイン名>@inline": false` を足して、デスクトップアプリから届くコピーを止めます。

   ```json
   "enabledPlugins": {
     "session-questions@kui-plugins": true,
     "session-questions@inline": false
   }
   ```

3. 新しいセッションを始めるか、`/reload-plugins` を実行します。

Claude Code 2.1.345 の SSH セッションで、session-questions のペインが手元のアプリに表示されることを確かめています。

## プラグイン

### session-questions

セッションの中で Claude がユーザーに求めた判断・許可・確認（質問）と、そのセッションでこれからやること（やること）を、そのセッションの中で管理する mod です。

- Claude は `mcp__session-questions__items` ツールで項目を足し（`add`）、消し（`resolve`）、一覧を見ます（`list`）。
- 項目はデスクトップアプリのチャット横のペイン「このセッションの質問」に出ます。ペインの「回答済み」「済んだ」ボタンでも消せます。
- 質問を足すときに `choices`（回答の選択肢）を渡すと、ペインの質問の下に選択肢ごとのボタンが出ます。押すと「「<質問>」への回答：<選択肢>」がユーザーの発言としてチャットに投稿され、その質問は一覧から消えます。Claude が作業中なら、作業が終わってから投稿されます。投稿できなかったときは質問が一覧に戻り、最新のエラーが一覧の上に残ります（次の回答が投稿されるか、「エラーを消す」ボタンを押すか、セッションが変わると消えます）。
- 項目があるあいだは、プロンプト入力欄の上に件数と「一覧を表示」ボタンが出ます。押すと、ペインと同じ一覧がその場に広がり、回答もできます（サイドパネルを非表示にしていても使えます）。閉じたペインは `/questions` で開き直せます。
- 一覧はセッションごとに保存され、アプリを再起動しても戻ります。保存に失敗しても項目は追加・削除され、エラーが一覧の上に残ります（`add`・`resolve` では Claude にもツールの結果で伝えます）。次に保存できるまでにアプリを再起動すると、保存できていない追加や削除は取り消されます。アプリを再起動せずに別のセッションへ移った場合は、元のセッションに戻ったときに保存し直します。保存した一覧を読み込めなかったときもエラーが残り、保存した一覧は上書きされません。次に一覧を操作したときに読み直し、その間に足した項目と合わせて表示します（読み直せると、このエラーは消えます）。

何をいつ登録するかはツールの説明に書いてあるので、CLAUDE.md などに使い方の指示を書かなくても Claude はこのツールを使います。デフォルトブランチにあるコードへの指摘や残った作業は GitHub issue にするものとして、この一覧には入れません。

Claude Code 2.1.330 で動作を確かめています（`plugin.json` の `engines["claude-code"]` は `>=2.1.330`）。

### speculation-guard

Claude の応答に「かもしれません」「はずです」「未確認」のような推測・未確認の言い回しがあると、Stop フックでターンの終わりを一度だけ止める mod です。

- Claude は、確かめられることをその場で確かめてから応答を直します。
- 直した応答は全文ではなく、直す箇所ごとに元の文を `>` で引用し、そのすぐ後に修正後の文を書きます。直す所がなければ「変更なし」とだけ返します。
- コードブロック、インラインコード、`>` の引用、「」の中の語では止めません。

インストールは session-questions と同じ手順で、プラグイン名を `speculation-guard` にします。

### pr-review

GitHub の issue と PR を片付け、レビューし、マージしてよいかを確かめるスキルをまとめたプラグインです。上から順に、前のスキルが後のスキルを呼びます。

| スキル                         | 役割                                                                                                                                                                             |
| ------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `/pr-review:issue-cleanup`     | 古い open な issue を選び、触るファイルが重ならないグループに分けて子セッションに PR を作らせ、各 PR を `review-by-change` でレビューする                                        |
| `/pr-review:review-by-change`  | 変更の性質に合うレビュースキルを選んで実行し、指摘に番号と扱い（直す／直さない／別の作業にする）を付けて直す。指摘を直したら `diff-test-quality`、最後に `fresh-approval` を呼ぶ |
| `/pr-review:diff-test-quality` | 差分で変わったコードを Stryker で書き換え、壊してもテストが成功する分岐と、何も検出しないテストを一覧にする                                                                      |
| `/pr-review:fresh-approval`    | レビューの経緯を渡さない複数のサブエージェントに、issue と差分だけから approve か却下かを判定させる                                                                              |

「Stacked PR」「スタックして」と言われたときと、Stack に入っている PR をマージするときは、上の流れとは別に `/pr-review:stacked-pr` を使い、`gh stack` で PR をつなぎます。base をつけ替えただけの PR で代わりにしません。

スキルの中から、次のものを呼びます。入っていないものは、そのスキルの該当する手順が使えません。

- [pstack](https://github.com/michael-denyer/pstack-claude) の `pstack:interrogate`・`pstack:blast-radius`・`pstack:thermo-nuclear-code-quality-review`・`pstack:statechart`・`pstack:architect` と、`pstack:principle-make-operations-idempotent`・`pstack:principle-test-behavior-not-implementation`・`pstack:principle-fix-root-causes`
- `pstack:statechart` は [mise](https://mise.jdx.dev/)（初回に TLC と Java をダウンロードする）と、Node.js 22.18〜22.x か 23.6 以上（Windows 以外では Bun か Deno でもよい）
- `code-review`・`security-review`（Claude Code に付いているスキル）
- `gh` と、Stacked PR を作るときは `gh stack` と `gh-stack` スキル
- デスクトップアプリの `start_session`・`SendMessage`（issue-cleanup が子セッションを始めてやり取りする）
- このリポジトリの session-questions の `mcp__session-questions__items`（判断に迷う指摘ややることを登録する）
- diff-test-quality は Node.js 22.18 以上と npm（TypeScript のスクリプトをそのまま実行する。Stryker は npm で版を調べ、対象のリポジトリのパッケージマネージャーで入れる）
- fresh-approval は Node.js 22.18 以上（判定するエージェントに渡すファイルを作る TypeScript のスクリプトを、そのまま実行する）

インストールは session-questions と同じ手順で、プラグイン名を `pr-review` にします。

## 開発

bun と Node.js のバージョンは `mise.toml` で固定しています。Node.js は、pr-review のスクリプトが動く下限のバージョンです。

```
mise install
bun install
```

| コマンド               | 内容                                                                                                                                    |
| ---------------------- | --------------------------------------------------------------------------------------------------------------------------------------- |
| `bun run ci`           | 下の 5 つをまとめて実行する（CI と同じ）                                                                                                |
| `bun run format:check` | `bun fmt --check` でフォーマットを確かめる（直すときは `bun run format`）                                                               |
| `bun run lint`         | oxlint                                                                                                                                  |
| `bun run validate`     | `claude plugin validate --strict`。マニフェストとフックのモジュールをチェックする                                                       |
| `bun run typecheck`    | `claude-code` の型定義をダウンロードし、`tsconfig.json`（厳格なオプション付き）のあるプラグインで `bun check` を実行する                |
| `bun run test`         | `hooks/hooks.json` のあるプラグインで `claude plugin test` を実行し、`plugins/*/tests/` の下の `*.test.mts` を `node --test` で実行する |

`claude` は devDependencies に入れたバージョンを使います。プラグインが想定する Claude Code のバージョンは、各 `plugin.json` の `engines["claude-code"]` に書きます。

`bun run typecheck` は、devDependencies の `@anthropic-ai/claude-code` と同じバージョンのタグから、Anthropic が公開している [型定義](https://github.com/anthropics/claude-code/blob/main/mods/types/claude-code.d.ts) を、`tsconfig.json` のあるプラグインの `.claude-plugin/types/claude-code/` にダウンロードします（git には入りません）。

プラグインを読み込んで試すときは、インストールしたものではなく、フォルダを直接読み込みます。

```
./node_modules/.bin/claude --plugin-dir plugins/session-questions
```

## ライセンス

MIT
