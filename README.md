# claude-plugins

自作の Claude Code プラグインをまとめたマーケットプレイスです。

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

## プラグイン

### session-questions

セッションの中で Claude がユーザーに求めた判断・許可・確認（質問）と、そのセッションでこれからやること（やること）を、そのセッションの中で管理する mod です。

- Claude は `mcp__session-questions__items` ツールで項目を足し（`add`）、消し（`resolve`）、一覧を見ます（`list`）。
- 項目はデスクトップアプリのチャット横のペイン「このセッションの質問」に出ます。ペインの「回答済み」「済んだ」ボタンでも消せます。
- 項目があるあいだは、プロンプト入力欄の上に件数と「ペインを開く」ボタンが出ます。`/questions` でもペインを開けます。
- 一覧はセッションごとに保存され、アプリを再起動しても戻ります。

Claude にこのツールを使わせるには、CLAUDE.md などに「ユーザーに判断を求めたら `mcp__session-questions__items` に登録し、答えをもらったら消す」といった指示を書きます。

## 開発

```
claude plugin validate plugins/session-questions
claude plugin test plugins/session-questions
```

## ライセンス

MIT
