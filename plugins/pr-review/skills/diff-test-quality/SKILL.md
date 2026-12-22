---
name: diff-test-quality
description: PR の差分に対するテストの質を、ミューテーションテスト（Stryker）で確かめる。差分で変わった分岐を壊してもテストが成功するもの（テストの不足）と、何も検出しないテスト・ほかのテストに含まれるテスト（無駄なテスト）を、決定論的な手順で一覧にする。「差分のテストの質」「テストカバレッジを確かめて」「無駄なテスト」「ミューテーションテスト」のときに使う。
---

# 差分のテストの質

行カバレッジは「通ったか」しか分からない。この手順では、差分で変わったコードを機械的に壊し、テストが失敗するかで「守られているか」を確かめる。そのうえで、テスト単位の「書き換え × テスト」の表から、無駄なテストを判定する。

書き換えは Stryker が規則で作るので、同じ差分なら毎回同じになる。表と判定も集合の計算なので、テストがフレークしなければ毎回同じになる。モデルの判断が入るのは、手順 4 の「壊しても挙動が変わらない書き換え」かどうかの判定だけ。そこには必ず理由を書く。

無駄なテストは報告だけにして、消さない。テストの名前が仕様を文書として残していることがあるので、消すかどうかは人が決める。

## 0. 準備

- 対象の PR の head から、自分専用の worktree をスクラッチパッドに作る（`git worktree add --detach <dir> origin/<branch>`）。子セッションや自分の作業ツリーでは実行しない。終わったら `git worktree remove --force <dir>` で消す。
- 依存を入れる：`npm ci --ignore-scripts`。Stryker は `npm install --no-save @stryker-mutator/core@<版> <ランナー>@<版>` で入れ、`package.json` を変えない。版は公開から 2 週間以上たったものにする（`npm view <pkg> time`）。
- worktree の `mise.toml` が信頼されず `node`・`npx` が mise のエラーで止まったら、そのコマンドの間だけ環境変数 `MISE_TRUSTED_CONFIG_PATHS` に worktree のパスを入れて実行する（`mise trust` で設定を書き換えない）。テストが実行されずに「失敗」と数えられることがあるので、必ず先にベースライン（書き換えなし）が成功することを確かめる。
- TypeScript 7 のリポジトリでは、Stryker が tsconfig を書き換える前処理が `ts.parseConfigFileTextToJson is not a function` で止まる（`typescript` 7 のパッケージに JS の API が無いため）。設定に `"tsconfigFile": "no-such-tsconfig.json"` のような存在しないファイル名を入れて、前処理を止める。
- Stryker はリポジトリ全体をサンドボックスにコピーし、全ファイルの型検査のコメントも書き換えようとする。大きな生成物（`public/` など）があるときは `"ignorePatterns"` で除き、`"disableTypeChecks": false` にする。git の状態を読む無関係なテストがサンドボックスで失敗するので、対象のテストだけを `include` に書いた専用の vitest の設定を `vitest.configFile` で渡す。
- Stryker の既定の作業ディレクトリ `.stryker-tmp` はドットで始まるので、テストの検出（Jest の `testMatch` など）がドットのディレクトリを除くと、ベースラインでテストが 0 件になる。`"tempDirName": "stryker-tmp"` を設定に入れる。
- Jest ランナーは `coverageAnalysis: "off"` なら jsdom の環境をそのまま使える。`perTest` にするときは `testEnvironment` を Stryker の環境に置き換える必要がある。

## 1. 差分の範囲を決める

```bash
git diff --unified=0 <base>...HEAD -- <ソースのディレクトリ>
```

`@@ -a,b +c,d @@` の `+c,d` から、変わった行の範囲（`c` から `c+d-1`）をファイルごとに取る。テストファイル、型だけの宣言、コメントだけの変更は除く。Stryker の `mutate` には `"src/foo.ts:10-20"` の形で行の範囲を書ける。

どのユニットテストも import していないファイル（エントリーポイントなど。`grep -rn "<ファイル名>" test` で確かめる）は、Stryker では `NoCoverage` にしかならないので `mutate` から外し、「E2E でしか確かめていない差分」として報告に書く。

判定の対象にするテストは、差分で追加・変更したテストにする。差分の追加行から `test("…")`・`it("…")` の名前を拾い、`describe` の名前と `" > "` でつないだ完全な名前を 1 行ずつファイルに書く（手順 5 の `--candidates`）。

## 2. Stryker を実行する

テストランナーに合わせて設定を書く。`node:test` を `tsx` で実行するリポジトリの例：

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
  },
  "mutate": ["src/lib/foo.ts:40-120"],
  "coverageAnalysis": "perTest",
  "reporters": ["json", "clear-text"],
  "jsonReporter": { "fileName": "reports/mutation.json" },
  "concurrency": 2,
  "timeoutMS": 20000
}
```

- `testFiles` は、差分のコードを呼ぶユニットテストのファイルに絞ると速い。E2E は入れない。
- vitest・jest・mocha のランナーは、テスト単位の `killedBy` をレポートに入れる。tap-runner はテストファイルを 1 件のテストとして扱う（`tap-test-runner.js` の `tapResultToTestResult` が `id: fileName` にする）ので、テスト単位の表は手順 5 で作る。
- 数分以上かかるので、バックグラウンドで実行する（`node node_modules/@stryker-mutator/core/bin/stryker.js run`）。
- すべての書き換えが `Survived` になったら、テストの不足ではなく計測の失敗を疑う。書き換えが有効になっていない。

### テストが workerd などの別の実行環境で動くとき

`@cloudflare/vitest-pool-workers` のように、テストが Node.js の外（workerd など）で動くリポジトリでは、Stryker で計測できない。

- vitest ランナー：サンドボックスの中でテストプールを起動できず、最初のテスト実行で止まる（`Failed to start cloudflare-pool worker`）。
- command ランナー：Stryker は環境変数で書き換えを切り替えるが、その環境変数が workerd の中に届かないので、すべての書き換えが `Survived` になる。

このときは、Stryker では書き換えを作るだけにして、当てるのは `apply-mutants.mjs` で行う。

1. command ランナーと `"inPlace": true`、`"concurrency": 1` で Stryker を実行し、`reports/mutation.json` を作る（結果の状態は使わない）。
2. `apply-mutants.mjs` で、書き換えを 1 件ずつソースに直接当ててテストを実行する。書き換えは Stryker と同じく括弧で囲んで当てる。囲まないと `a && b ?? ""` のように別の式になる。

```bash
node "${CLAUDE_SKILL_DIR}/apply-mutants.mjs" --root <worktree> \
  --report reports/mutation.json --out <スクラッチパッド>/mutants.json --json <worktree>/vt.json \
  -- npx vitest run --project <プロジェクト> --reporter=json --outputFile=<worktree>/vt.json
```

結果の `failed` が空のものが `Survived`、空でないものが `Killed` で、`failed` に失敗したテストの名前が入る。手順 3・4 はこの結果で読み、手順 5 の表も `failed` から作る（`test-matrix.mjs` は使わない）。1 件ごとにテストを実行するので、200 件で 20 分ほどかかる。バックグラウンドで実行する。

## 3. テストの不足を読む

`reports/mutation.json` の `files.<file>.mutants[]` を見る。差分の範囲の書き換えのうち：

- `Survived`：壊してもテストが成功した。テストの不足の候補。
- `NoCoverage`：どのテストも通らない。テストの不足。
- `Timeout`：テストが止まった。検出はできているが、無限ループやキューの詰まりを示すことがあるので、どの書き換えかを報告に書く。
- `Killed`：守られている。

## 4. 壊しても挙動が変わらない書き換えを除く

`Survived` のそれぞれについて、書き換えたコードを読み、挙動が変わらないか（等価な書き換えか）を判定する。等価なら、理由を 1 行で書いて除く。例：`"own" in t || t.id !== null` を `t.id !== null` にしても、`{own}` では `t.id` が `undefined` なので結果が同じ。等価でないものが、足すべきテストになる。足すテストには、どの書き換えで失敗すべきかを書く。

## 5. 無駄なテストを判定する

```bash
node "${CLAUDE_SKILL_DIR}/test-matrix.mjs" \
  --report reports/mutation.json --out <スクラッチパッド>/matrix.json \
  --timeout 60 --candidates <手順 1 のファイル> \
  -- "<node の絶対パス> --import tsx --test --test-reporter=tap --test-timeout=10000 <テストファイル…>"
```

- `test-matrix.mjs` はテストの出力を TAP として読む。jest のリポジトリでは使えず、jest ランナーの `killedBy` も、書き換えごとに最初に失敗したテスト 1 件しか入らない（`coverageAnalysis: "off"` のとき）。jest では、この手順を省いて理由を報告に書くか、`apply-mutants.mjs` に `npx jest --json --outputFile=<file>` を渡して `failed` から表を作る。
- `Killed` の書き換えを 1 件ずつ当て直し、どのテストが失敗したかを記録して、元に戻す。
- `detectsNothing`：差分のコードのどの書き換えでも失敗しないテスト。差分のコードについては何も守っていない（ほかのコードを守っている可能性はあるので、そのテストが何を呼んでいるかを読んで報告に書く）。
- `subsumed`：失敗させる書き換えの集合が、別のテストの集合に含まれるテスト。`equal: true` なら互いに同じ集合。
- `excluded` の `timeout`・`error`・`survived`（Stryker では失敗したのに、当て直すと成功したもの）は判定から外れている。フレークの疑いとして報告に書く。
- 判定は、Stryker で書き換えたファイルについてだけ正しい。別のファイル（例：content-root）を確かめるテストは、そのファイルの書き換えがなければ「含まれる」「何も検出しない」と誤って出る。候補のテストが確かめるソースのファイルは、すべて `mutate` に入れる（差分の行の範囲に限らず、そのファイル全体でよい）。それができないテストは候補から外す。

## 6. 報告と修正

- 指摘には `pr-review:review-by-change` の「指摘の番号と扱いの書き方」の形で番号・扱い・理由を付ける。
  - テストの不足：手順 3・4 の結果。書き換えの場所（`file:line`）、元のコード、書き換え後、足すべきテスト。
  - 無駄なテスト：手順 5 の結果。扱いは原則「直さない（報告のみ）」。
- テストを足したら、同じ設定で Stryker を実行し直し、対象の書き換えが `Killed` になったことを確かめてから報告する。
