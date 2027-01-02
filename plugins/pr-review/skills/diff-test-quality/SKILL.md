---
name: diff-test-quality
description: PR の差分に対するテストの質を、ミューテーションテスト（Stryker）で確かめる。対象は JavaScript・TypeScript のコードだけ。差分で変わった分岐を壊してもテストが成功するもの（テストの不足）と、何も検出しないテスト・ほかのテストに含まれるテスト（無駄なテスト）を、決定論的な手順で一覧にする。「差分のテストの質」「テストカバレッジを確かめて」「無駄なテスト」「ミューテーションテスト」のときに使う。
---

# 差分のテストの質

対象は JavaScript・TypeScript のコードだけ。ほかの言語のコードにはこのスキルを使わず、使わなかったことと理由を報告に書く。

行カバレッジは「通ったか」しか分からない。この手順では、差分で変わったコードを機械的に壊し、テストが失敗するかで「守られているか」を確かめる。そのうえで、テスト単位の「書き換え × テスト」の表から、無駄なテストを判定する。

書き換えは Stryker が規則で作るので、同じ差分なら毎回同じになる。表と判定も集合の計算なので、テストがフレークしなければ毎回同じになる。モデルの判断が入るのは、手順 4 の「壊しても挙動が変わらない書き換え」かどうかの判定だけ。そこには必ず理由を書く。

無駄なテストは報告だけにして、消さない。テストの名前が仕様を文書として残していることがあるので、消すかどうかは人が決める。

## 0. 準備

- 対象の PR の head から、自分専用の worktree をスクラッチパッドに作る（`git worktree add --detach <dir> origin/<branch>`）。子セッションや自分の作業ツリーでは実行しない。終わったら `git worktree remove --force <dir>` で消す。
  - Windows では、スクラッチパッドではなく、リポジトリの外の短いパス（`~/dtq-1` など）に作る。スクラッチパッドの下では Stryker の依存のパスが 260 文字を超え、起動が `ERR_PACKAGE_IMPORT_NOT_DEFINED`（`Package import specifier "#identifier" is not defined`）で止まる。リポジトリの中（`.claude/worktrees/` など）は、git で無視されていないと未追跡のファイルになり、外側のテストや lint に拾われることもあるので使わない。
  - `git worktree remove --force` が `Filename too long` で失敗すると、worktree の登録だけが消えてフォルダーが残る。残ったフォルダーは `node -e 'fs.rmSync(process.argv[1], { recursive: true })' <dir>` で消す。
- 対象のリポジトリの lockfile に合うコマンドで、依存を入れてから Stryker を入れる。`<Stryker>` は `@stryker-mutator/core@<版> <ランナー>@<版>` で、版は公開から 2 週間以上たったものにする（`npm view <pkg> time`）。

  | lockfile            | 依存                                              | Stryker                                        |
  | ------------------- | ------------------------------------------------- | ---------------------------------------------- |
  | `package-lock.json` | `npm ci --ignore-scripts`                         | `npm install --no-save <Stryker>`              |
  | `bun.lock`          | `bun install --frozen-lockfile --ignore-scripts`  | `bun add --no-save --ignore-scripts <Stryker>` |
  | `pnpm-lock.yaml`    | `pnpm install --frozen-lockfile --ignore-scripts` | `pnpm add -D --ignore-scripts <Stryker>`       |

  pnpm か、bun の isolated（`node_modules/.bun` がある）のときは、次の点に注意する。

  - `npm install --no-save` は、どちらの `node_modules` でもエラーで止まるので使わない。
  - Stryker がランナーを自動で見つけられず、`Cannot find TestRunner plugin` で止まる。Stryker の設定に `"plugins": ["@stryker-mutator/<ランナー>"]` を書く（[公式の説明](https://stryker-mutator.io/docs/stryker-js/troubleshooting/)）。
  - `pnpm add` には `--no-save` がなく、`package.json` と `pnpm-lock.yaml` が変わる。この worktree は消すので、そのままにしてコミットしない。workspace のルートで `ERR_PNPM_ADDING_TO_ROOT` になったら（pnpm 9 など）、`-w` を付ける。

- worktree の `mise.toml` が信頼されず `node`・`npx` が mise のエラーで止まったら、そのコマンドの間だけ環境変数 `MISE_TRUSTED_CONFIG_PATHS` に worktree のパスを入れて実行する（`mise trust` で設定を書き換えない）。テストが実行されずに「失敗」と数えられることがあるので、必ず先にベースライン（書き換えなし）が成功することを確かめる。
- `stryker-diff.mts` と `test-matrix.mts` は Node.js 22.18 以上で実行する。対象のリポジトリの `mise.toml` などが古い Node.js を選ぶと、`Unknown file extension ".mts"` で止まるので、22.18 以上の `node` の絶対パスで実行する。`stryker-diff.mts` は Stryker も同じ `node` で動かすので、テストがその版で成功することも確かめる。
- TypeScript 7 のリポジトリでは、Stryker が tsconfig を書き換える前処理が `ts.parseConfigFileTextToJson is not a function` で止まる（`typescript` 7 のパッケージに JS の API が無いため）。設定に `"tsconfigFile": "no-such-tsconfig.json"` のような存在しないファイル名を入れて、前処理を止める。
- Stryker はリポジトリ全体をサンドボックスにコピーし、全ファイルの型検査のコメントも書き換えようとする。大きな生成物（`public/` など）があるときは `"ignorePatterns"` で除き、`"disableTypeChecks": false` にする。git の状態を読む無関係なテストがサンドボックスで失敗するので、対象のテストだけを `include` に書いた専用の vitest の設定を `vitest.configFile` で渡す。
- Stryker の既定の作業ディレクトリ `.stryker-tmp` はドットで始まるので、テストの検出（Jest の `testMatch` など）がドットのディレクトリを除くと、ベースラインでテストが 0 件になる。`"tempDirName": "stryker-tmp"` を設定に入れる。
- Jest ランナーは `coverageAnalysis: "off"` なら jsdom の環境をそのまま使える。`perTest` にするときは `testEnvironment` を Stryker の環境に置き換える必要がある。

## 1. 対象を決める

書き換えるファイルを選ぶ。`git diff --name-only <base>...HEAD -- <ソースのディレクトリ>` のうち、テストファイル、型だけの宣言、コメントだけの変更は除く。変わった行の範囲は、手順 2 の `stryker-diff.mts` が取る。

確かめるテストが Playwright にしかないファイルは、手順 2 の「Playwright のテストで確かめるとき」で実行する。ユニットテストと Playwright のテストの両方があるファイルは、先にユニットテストで実行し、残った書き換えだけを Playwright のテストで確かめる。

どのテストも通らないファイル（エントリーポイントなど。`grep -rn "<ファイル名>" test` で確かめる）は、`NoCoverage` にしかならないので対象から外し、「テストで確かめていない差分」として報告に書く。

判定の対象にするテストは、差分で追加・変更したテストにする。差分の追加行から `test("…")`・`it("…")` の名前を拾い、`describe` の名前と `" > "` でつないだ完全な名前（例：`clamp > 下限`）を 1 行ずつファイルに書く（手順 5 の `--candidates`）。どのランナーでも、テストファイルのパスは付けない。`detectsNothing` などの結果に出る名前には先頭にパスが付くことがあるので、そこから写すときは外す。

## 2. Stryker を実行する

```bash
node "${CLAUDE_SKILL_DIR}/stryker-diff.mts" --root <worktree> --base <比較の基準のコミット> \
  -- <手順 1 で選んだファイル…>
```

`stryker-diff.mts` は、`<base>` との分岐点から変わった行だけを `mutate` に入れて Stryker を実行し、残った書き換え（`Survived`・`NoCoverage`・`Timeout`）を、場所・元のコード（`-`）・書き換え後（`+`）つきで表示する。レポートは `reports/mutation.json` に出る（`--report` で変えられる）。

インデントが変わっただけの行は対象にしない。行の途中や文字列の中でも、続く空白の数（1 個以上どうし）だけが違う行は対象にしないので、確かめるときは `--full <ファイル>` でファイル全体を書き換える。

設定は、worktree の直下にある Stryker の設定ファイルを引き継ぐ。別の設定を使うときは `--config` で渡す。`mutate`・`disableBail`・`incremental`・`reporters`・`jsonReporter`・`thresholds.break` はスクリプトが上書きするので、書かなくてよい。

リポジトリに設定がないか、「0. 準備」の調整が要るときは、テストランナーに合わせて設定を書く。vitest の例：

```json
{
  "testRunner": "vitest",
  "coverageAnalysis": "perTest",
  "concurrency": 2,
  "timeoutMS": 20000
}
```

`node:test` を `tsx` で実行するリポジトリでは、`testRunner` を次に置き換える：

```json
{
  "testRunner": "tap",
  "tap": {
    "testFiles": ["test/**/*.test.ts"],
    "nodeArgs": [
      "--import",
      "tsx",
      "--test-reporter=tap",
      "-r",
      "{{hookFile}}",
      "{{testFile}}"
    ]
  }
}
```

- 実行するテストは、差分のコードを呼ぶユニットテストのファイルに絞ると速い（tap は `tap.testFiles`、vitest は `vitest.configFile` で渡す設定の `include`）。Playwright のテストは入れない（下の「Playwright のテストで確かめるとき」で実行する）。
- vitest・jest・mocha のランナーは、書き換えごとに失敗したテストを `killedBy` に入れる。[`disableBail`](https://stryker-mutator.io/docs/stryker-js/configuration/#disablebail-boolean) は既定の `false` だと最初に失敗した 1 件だけなので、`stryker-diff.mts` が `true` にして全部入れる（手順 5 で使う）。書き換えごとに残りのテストも実行する分、遅くなる。
- tap-runner はテストファイルを 1 件のテストとして扱うので、`disableBail: true` でも `killedBy` はファイル単位にしかならない。テスト単位の表は、手順 5 で書き換えを当て直して作る。
- 数分以上かかるので、バックグラウンドで実行する。
- すべての書き換えが `Survived` になったら、テストの不足ではなく計測の失敗を疑う。書き換えが有効になっていない。

### テストが workerd などの別の実行環境で動くとき

`@cloudflare/vitest-pool-workers` のように、テストが Node.js の外（workerd など）で動くリポジトリでは、Stryker で計測できない。

- vitest ランナー：サンドボックスの中でテストプールを起動できず、最初のテスト実行で止まる（`Failed to start cloudflare-pool worker`）。
- command ランナー：Stryker は環境変数で書き換えを切り替えるが、その環境変数が workerd の中に届かないので、すべての書き換えが `Survived` になる。

このときは、Stryker では書き換えを作るだけにして、当てるのは `test-matrix.mts` で行う。

1. `--config` で command ランナーと `"inPlace": true`、`"concurrency": 1` の設定を渡して `stryker-diff.mts` を実行し、`reports/mutation.json` を作る（結果の状態は使わない）。
2. `test-matrix.mts` に `--all` を付けて、レポートの状態にかかわらず、書き換えを 1 件ずつソースに直接当ててテストを実行する。

```bash
node "${CLAUDE_SKILL_DIR}/test-matrix.mts" --all --root <worktree> \
  --report <worktree>/reports/mutation.json --out <スクラッチパッド>/matrix.json \
  --timeout 180 --candidates <手順 1 のファイル> --json vt.json \
  -- "npx vitest run --project <プロジェクト> --reporter=json --outputFile=vt.json"
```

結果の `results[]` の `status` を、手順 3・4 で Stryker の状態の代わりに読む（`survived` が `Survived`、`killed` が `Killed`、`timeout` が `Timeout`）。`error` は、テストを読み込めないか、`beforeAll` などテスト以外の場所で失敗したもの。書き換えは検出できているのでテストの不足に数えないが、どのテストが検出したかは分からない。`detectsNothing`・`subsumed` も同時に出るので、手順 5 では実行し直さずこの結果を使う。1 件ごとにテストを実行するので、200 件で 20 分ほどかかる。バックグラウンドで実行する。長いときは、下の「`test-matrix.mts` を複数の worktree で並行に実行する」を使う。

### Playwright のテストで確かめるとき

Stryker には Playwright のランナーがない。書き換えを環境変数で切り替える command ランナーも、ブラウザーの中で動くコードには届かない。上の workerd の場合と同じく、Stryker では書き換えを作るだけにして、`test-matrix.mts` で 1 件ずつ当てる。

1. 次の設定を `--config` で、`reports/mutation-pw.json` を `--report` で渡して `stryker-diff.mts` を実行する。`--report` を省くと、ユニットテストで作ったレポートを上書きする。テストの代わりにすぐ成功するコマンドを渡すので、すべて `Survived` になる（結果の状態は使わない）。

   ```json
   {
     "testRunner": "command",
     "commandRunner": { "command": "node --version" },
     "coverageAnalysis": "off",
     "tsconfigFile": "no-such-tsconfig.json"
   }
   ```

2. 環境変数 `PLAYWRIGHT_JSON_OUTPUT_FILE` と `--json` に同じパスを渡して、`test-matrix.mts` を実行する。Playwright 1.43 以前にはこの環境変数がないので、代わりに `PLAYWRIGHT_JSON_OUTPUT_NAME` を使う。Windows で `channel: "chromium"` かヘッドあり（拡張機能のテストなど）なら、下のコマンドの `npx playwright test` に `--workers=25%`（論理コア数の 1/4）を足す。`test-matrix.mts` はテストの優先度を下げて実行するが、この場合は Chromium がレンダラーの優先度を Normal に戻すので、それだけでは CPU の使用率が 9 割前後のままになる。`--workers=25%` を付けると、所要時間は延びる（CPU を使うテストで計って約 1.6 倍）。

   ```bash
   PLAYWRIGHT_JSON_OUTPUT_FILE=pw.json node "${CLAUDE_SKILL_DIR}/test-matrix.mts" --all --root <worktree> \
     --report <worktree>/reports/mutation-pw.json --out <スクラッチパッド>/matrix-pw.json \
     --timeout 180 --candidates <「1. 対象を決める」で作ったファイル> --json pw.json \
     -- "npx playwright test --reporter=json --retries=0 <テストファイル…>"
   ```

- ユニットテストで残った書き換えだけを確かめるときは、上の 1（`stryker-diff.mts` で書き換えを作る）を飛ばす。ユニットテストで作ったレポートを `--report` に渡し、`--all` の代わりに `--survived` を付ける。`detectsNothing` と `subsumed` は、残った書き換えだけで判定した結果なので使わない。ユニットテストが workerd で動くリポジトリでは、レポートが全件 `Survived` なので `--survived` で絞れない。全件を当てた結果と、ユニットテストの `matrix.json` の両方で `survived` のものを、残った書き換えとする。
- テストがソースを直接読み込む（実行のたびにバンドルする）なら、上のコマンドのままでよい。ビルドした成果物を読み込むなら、コマンドを `<ビルドのコマンド> && npx playwright test …` にする。ビルドを忘れると、すべて `survived` になる。ビルドのコマンドが型検査も実行するなら、型検査は外す。型エラーになった書き換えが、テストを実行しないまま `error` になる。
- `--fully-parallel` を付けると、1 つのファイルの中のテストも並列に実行されて速くなる。順番に依存するテストがあるファイルには付けない。
- 1 件ごとに Playwright とブラウザーを起動し直すので時間がかかる。先に書き換えなしで 1 回実行し、かかった時間 × 書き換えの件数で見積もる。長すぎるときは、下の「Playwright の実行を速くする」と「`test-matrix.mts` を複数の worktree で並行に実行する」を使う。それでも長いときだけ、`stryker-diff.mts` に渡すファイルや、実行するテストファイルを絞り、確かめていない書き換えの範囲を報告に書く。
- 結果の読み方は、上の workerd の場合と同じ。ただし `beforeAll` の失敗は `error` にならず、その describe の最初のテストが検出したことになる。`test.describe.serial` の中で失敗したときも同じで、後ろのテストは実行されない。実行されなかったテストは、`detectsNothing` と `subsumed` に出ても無駄なテストとは限らない。

#### Playwright の実行を速くする

次の 1〜3 は、組み合わせて使える。Windows の小さなプロジェクト（テスト 6 件）で計ると、1 と 2 で 1 件あたり 3.1 秒が 1.5 秒になり、テストが 5 件失敗する書き換えは、3 も使うと 7.3 秒が 2.5 秒になった。

1. コマンドの `npx playwright test` を `node node_modules/@playwright/test/cli.js test` にする。
2. ブラウザーを起動したままにして、環境変数 [`PW_TEST_CONNECT_WS_ENDPOINT`](https://playwright.dev/docs/docker#remote-connection) でつなぐ。次のコマンドを worktree の直下でバックグラウンドで実行し、表示された `ws://` の URL を、`test-matrix.mts` を実行するときの `PW_TEST_CONNECT_WS_ENDPOINT` に入れる。終わったらこのプロセスを止める。

   ```bash
   node --input-type=module -e 'import os from "node:os"; import { chromium } from "@playwright/test"; os.setPriority(os.constants.priority.PRIORITY_BELOW_NORMAL); const server = await chromium.launchServer({ channel: "chromium" }); console.log(server.wsEndpoint());'
   ```

   - `test-matrix.mts` が下げる優先度は、別に起動したこのブラウザーには届かないので、上のコマンドの中で下げている。Windows で `channel: "chromium"` なら、それでもレンダラーの優先度は Normal に戻るので、「Playwright のテストで確かめるとき」の 2 と同じく、テストのコマンドに `--workers=25%` も付ける。
   - つなぐと、Playwright の設定の `channel`・`headless`・`launchOptions` は使われない。同じ値を [`launchServer`](https://playwright.dev/docs/api/class-browsertype#browser-type-launch-server) に渡す（設定に `channel` がなければ `channel` を消す）。
   - 使えるのは、`page`・`context`・`browser` のフィクスチャを使い、ブラウザーが 1 種類のテストだけ。拡張機能のテストのように `launchPersistentContext` や `launch` を自分で呼ぶものは、つながらずに毎回起動する。
   - ソースは実行のたびにバンドルかビルドをし直す（上のコマンドのまま）。ブラウザーと一緒に開発サーバーなどを起動したままにすると、前の書き換えの成果物を読むことがある。
   - ページとコンテキストはテストごとに作り直されるので、Cookie やストレージは次の書き換えに残らない。無限ループになった書き換えのページも、そのテストが終わると閉じる。ブラウザーのプロセスは共有するので、落ちるとそのあとの書き換えがすべて `killed` になる。`test-matrix.mts` が終わったら、同じ環境変数のまま書き換えなしのテストを 1 回実行し、成功することを確かめる。失敗したら、ブラウザーを起動し直して最初からやり直す。

3. 無駄なテストの判定（`detectsNothing`・`subsumed`）が要らないとき（`--survived` で実行するときなど）は、テストのコマンドに `-x` を付け、最初の失敗で止める。Playwright は[テストが失敗するたびにワーカーを起動し直す](https://playwright.dev/docs/test-parallel#worker-processes)ので、多くのテストが失敗する書き換えで効く。`killedBy` には、止まるまでに失敗したテストしか入らない。

### mod のテスト（`claude plugin test`）のとき

Stryker には `claude plugin test` のランナーがない。command ランナーに渡しても、書き換えを切り替える環境変数が mod のコードに届かず、すべて `Survived` になる。上の workerd の場合と同じく、Stryker では書き換えを作るだけにして、`test-matrix.mts` で 1 件ずつ当てる。`test-matrix.mts` は `claude plugin test` の出力をそのまま読むので、`--json` は渡さない。出力の形とここに書いた挙動は、Claude Code 2.1.330 で確かめた。

mod のテストはソースを `import` せずにプラグインごと読み込むので、テストがファイル名を参照していなくても「1. 対象を決める」の対象から外さない。

1. 依存は「0. 準備」の表のコマンドから `--ignore-scripts` を外して入れる（bun なら `bun install --frozen-lockfile`）。npm では、付けると `claude` の本体が入らない。そのあと Stryker を、表のコマンドのまま `@stryker-mutator/core@<版>` だけ入れる（ランナーは要らない）。
2. 「Playwright のテストで確かめるとき」の 1 の設定を `--config` で渡して、`stryker-diff.mts` を実行する（`--report` は省いてよい）。
3. `test-matrix.mts` を実行する。テストのコマンドは、対象のリポジトリが固定した版の `claude` を呼ぶもの（`bun run claude` など）にする。

   ```bash
   node "${CLAUDE_SKILL_DIR}/test-matrix.mts" --all --root <worktree> \
     --report <worktree>/reports/mutation.json --out <スクラッチパッド>/matrix.json \
     --candidates <「1. 対象を決める」で作ったファイル> \
     -- "bun run claude plugin test <mod のフォルダ>"
   ```

結果の読み方は、上の workerd の場合と同じ。処理されなかった Promise の reject など、テストの外の失敗だけになった書き換えも `error` になる。1 件ごとにテストを実行するので、バックグラウンドで実行する。長いときは、下の「`test-matrix.mts` を複数の worktree で並行に実行する」を使う。

### `test-matrix.mts` を複数の worktree で並行に実行する

書き換えを 1 件ずつ当てるのに時間がかかるときは、`--root` を複数回渡す。書き換えを worktree に分担して並行に当て、結果を 1 つにまとめて判定する。1 ファイルの差分でも分担でき、`--out` の結果は worktree が 1 つのときと同じになる。

```bash
node "${CLAUDE_SKILL_DIR}/test-matrix.mts" --all --root <worktree 1> --root <worktree 2> \
  --report <worktree 1>/reports/mutation.json --out <スクラッチパッド>/matrix.json \
  --candidates <「1. 対象を決める」で作ったファイル> -- "<テストのコマンド>"
```

- どの worktree も、「0. 準備」の手順で同じコミットから作り、依存と Stryker を入れる。`test-matrix.mts` が読む Stryker は最初の `--root` のものだけだが、入れるものが違うと、テストの結果が worktree で変わることがある。`stryker-diff.mts` は、そのうち 1 つで 1 回だけ実行する。
- 始める前に、書き換えなしのテストを全部の worktree で同時に実行する。1 つでも失敗するか、成功したテストが worktree で違えば、書き換えを当てずに止まる。
- テストを足したり直したりして実行し直すときは、全部の worktree に同じ変更を入れる。見つかるのは、成功したテストの名前と件数の違いと、書き換えるソースの違いだけ。名前が同じで中身だけが違うテストや、ほかのファイルの違いは見つからず、worktree で違う結果が混ざる。
- テスト用のサーバー（`webServer` など）のポートは、worktree ごとに変える。同じポートだと、片方がサーバーを起動できずに失敗する。[`reuseExistingServer`](https://playwright.dev/docs/test-webserver) が `true` なら、失敗せずに別の worktree のサーバーにつながり、別の書き換えの結果が混ざる。
  - テストのコマンドには、`--root` の順番（0 から）が環境変数 `TEST_MATRIX_INDEX` で渡る。ポートを環境変数 `PORT` で受け取るなら、コマンドを `PORT=300$TEST_MATRIX_INDEX npx playwright test …`（Windows では `set PORT=300%TEST_MATRIX_INDEX%&& npx playwright test …`）にする。bash が `$TEST_MATRIX_INDEX` を先に展開しないように、`--` のあとは `"` ではなく `'` で囲む。
  - ポートを環境変数で受け取らないなら、worktree ごとに設定ファイルを書き換える（コミットしない）。
- `--json` と、テストのコマンドがレポートを書くパスは、相対パスにする（worktree ごとのパスになる）。
- テストは優先度を下げて実行するので、CPU を使い切っても PC の操作は優先される。メモリーとディスクの取り合いは防げないので、worktree は 2〜4 個にする。「Playwright のテストで確かめるとき」の 2 の `--workers=25%` は worktree ごとに効くので、worktree の数で割った値にする。
- CPU を取り合うとテストが遅くなり、`timeout` が増えることがある。`timeout` になった書き換えがあれば、`--timeout` を延ばすか worktree を減らして確かめ直す。

## 3. テストの不足を読む

`stryker-diff.mts` の表示を読む。`Killed` を含む全部は `reports/mutation.json` の `files.<file>.mutants[]` にある。差分の範囲の書き換えのうち：

- `Survived`：壊してもテストが成功した。テストの不足の候補。
- `NoCoverage`：どのテストも通らない。テストの不足。
- `Timeout`：テストが止まった。検出はできているが、無限ループやキューの詰まりを示すことがあるので、どの書き換えかを報告に書く。
- `Killed`：守られている。

## 4. 壊しても挙動が変わらない書き換えを除く

`Survived` のそれぞれについて、書き換えたコードを読み、挙動が変わらないか（等価な書き換えか）を判定する。等価なら、理由を 1 行で書いて除く。例：`"own" in t || t.id !== null` を `t.id !== null` にしても、`{own}` では `t.id` が `undefined` なので結果が同じ。等価でないものが、足すべきテストになる。足すテストには、どの書き換えで失敗すべきかを書く。

## 5. 無駄なテストを判定する

vitest・jest・mocha では、手順 2 のレポートから判定する。テストは実行し直さない。

```bash
node "${CLAUDE_SKILL_DIR}/test-matrix.mts" \
  --report reports/mutation.json --out <スクラッチパッド>/matrix.json \
  --candidates <手順 1 のファイル>
```

tap では、`--` のあとにテストのコマンドを渡し、worktree で実行する（別の場所から実行するときは `--root <worktree>`）。`Killed` の書き換えを 1 件ずつ当て直し、どのテストが失敗したかを TAP の出力から記録して、元に戻す。

```bash
node "${CLAUDE_SKILL_DIR}/test-matrix.mts" \
  --report reports/mutation.json --out <スクラッチパッド>/matrix.json \
  --timeout 60 --candidates <手順 1 のファイル> \
  -- "<node の絶対パス> --import tsx --test --test-reporter=tap --test-timeout=10000 <テストファイル…>"
```

- `notFound`：候補のうち、実行したテストに同じ名前がないもの。名前の書き間違いか、先頭にテストファイルのパスを付けたか、テストが実行されていない。直して実行し直すまで、そのテストは判定できていない。`test.each` の名前は、展開後の名前で書く。
- `detectsNothing`：差分のコードのどの書き換えでも失敗しないテスト。差分のコードについては何も守っていない（ほかのコードを守っている可能性はあるので、そのテストが何を呼んでいるかを読んで報告に書く）。
- `subsumed`：失敗させる書き換えの集合が、別のテストの集合に含まれるテスト。`equal: true` なら互いに同じ集合。
- `excluded` は判定から外した書き換え。
  - `timeout`・`runtimeerror`・`compileerror`：どのテストが検出したかが分からないので、これだけを検出するテストは `detectsNothing` に誤って出る。`excluded` の書き換えの場所と照らして確かめる。
  - `error`・`survived`（当て直したときだけ出る）：Stryker では失敗したのに、当て直すとテストを実行できなかったものと、成功したもの。フレークの疑いとして報告に書く。
- 完全な名前が同じテストは区別できず、1 件にまとまる（vitest のレポートと `--json` の当て直しは同じファイルの中、jest・mocha のレポートと tap の当て直しは全ファイルの中）。候補に同じ名前のテストがあれば、判定から外す。
- jest のレポートにはスキップしたテストも入り、`detectsNothing` に出る。無駄なテストに数えない。
- 判定は、Stryker で書き換えたファイルについてだけ正しい。別のファイル（例：content-root）を確かめるテストは、そのファイルの書き換えがなければ「含まれる」「何も検出しない」と誤って出る。候補のテストが確かめるソースのファイルは、`stryker-diff.mts` の `--full <ファイル>`（複数回書ける）に渡して、ファイル全体を書き換える。テストだけを足した PR のように変更行のあるファイルがないときは、同じファイルを `--` のあとにも書く。それができないテストは候補から外す。

## 6. 報告と修正

- 指摘には `pr-review:review-by-change` の「指摘の番号と扱いの書き方」の形で番号・扱い・理由を付ける。
  - テストの不足：手順 3・4 の結果。書き換えの場所（`file:line`）、元のコード、書き換え後、足すべきテスト。
  - 無駄なテスト：手順 5 の結果。扱いは原則「直さない（報告のみ）」。
- テストを足したら、同じ引数で `stryker-diff.mts` を実行し直し、対象の書き換えが `Killed` になったことを確かめてから報告する。`test-matrix.mts` で当てたとき（workerd・Playwright・mod）は、`stryker-diff.mts` の結果は変わらないので、`test-matrix.mts` を実行し直して `killed` を確かめる。
