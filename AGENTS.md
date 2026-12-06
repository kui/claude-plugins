# AGENTS.md

## worktree で始まったセッション

デスクトップアプリで読み込まれるのはメインのチェックアウトのファイルだけなので、プラグインの開発は試行錯誤のたびに worktree からメインのチェックアウトへ切り替える手間がかかる。セッションが worktree で始まっていたら、作業を始める前に、worktree のまま進めるか、メインのチェックアウトで新しいセッションを始めるかをユーザーに確かめる。

- worktree で始まったセッションは、メインのチェックアウトのファイルを編集できず、作業フォルダーも移せない（`request_directory` でアクセスをもらっても編集はできない）。
- メインのチェックアウトを選ばれたら、`start_session` で `cwd` をメインのチェックアウトにし、`use_worktree: false` を付けて新しいセッションを始め、作業を引き継ぐ。
- 逆に、メインのチェックアウトで始まったセッションで worktree での作業を求められたら、`EnterWorktree` で worktree に移る。

## 開発環境

- `claude` は `bun run` から実行し、devDependencies で固定したバージョンを使う。PATH 上の `claude` はバージョンが違い、validate の結果も変わる。
- `bun fmt` は `fmt` という名前のスクリプトがあるとそちらを実行するので、スクリプト名に `fmt` を使わない。
- Windows の Git Bash で mise のシムが `cannot find binary path` で失敗するときは、`mise exec -- bun run ci` のように `mise exec` を通す。
- `claude plugin validate --strict` の `ICON_MISSING` の警告は、今は対応しない（アイコンは付けない）。

## デスクトップアプリで試す

バージョンを上げたり main にマージしたりしなくても試せる。

- `claude plugin marketplace add <このリポジトリのパス>` でマーケットプレイスをローカルのフォルダから登録していると、プラグインはそのフォルダから直接読み込まれる。ファイルを直したら、試すセッションのメッセージ入力欄で `/reload-plugins` を実行すると反映される。
- 読み込まれるのは登録したフォルダ（メインのチェックアウト）のファイルだけ。worktree のブランチを試すときは、worktree でコミットし、メインのチェックアウトで `git switch --detach <ブランチ>` してから `/reload-plugins` を実行する。マージしたら main に戻す。
- ローカルのフォルダから読み込む環境には `version` を上げなくても変更が届く。GitHub からインストールした人に `claude plugin update` で届けるには、`plugin.json` の `version` を上げる。
