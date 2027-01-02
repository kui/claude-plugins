import { atom, read, update } from "claude-code";
import type {
  Elements,
  EngineInterface,
  Register,
  RenderSurface,
} from "claude-code";

import type { Addition, Item, ItemKind, Removal, Sending } from "../types";

const PANE = "session-questions";
const TITLE = "このセッションの質問";
const TOOL = "items";

const items = atom({ plugin: "session-questions", key: "items" } as const, [], {
  shape: "items-1",
});

// 回答の投稿や一覧の読み込み・保存に失敗したときの、最新のエラー 1 件。owner のセッションのものだけを入れる。
const lastError = atom(
  { plugin: "session-questions", key: "lastError" } as const,
  null,
);

const bandExpanded = atom(
  { plugin: "session-questions", key: "bandExpanded" } as const,
  false,
);

// items を書いたセッションの id。空にした一覧と未使用の $.state を見分け、id が変わったあとの取り違えも防ぐ。
const owner = atom(
  { plugin: "session-questions", key: "owner" } as const,
  null,
);

// owner のセッションの $.store の一覧を、まだ items に読み込めていない。
const unread = atom(
  { plugin: "session-questions", key: "unread" } as const,
  false,
);

// owner のセッションの保存が $.store にないと確かめられている。unread が true の間は使わない。
const absent = atom(
  { plugin: "session-questions", key: "absent" } as const,
  false,
);

// 回答の投稿を待つ間、隠しておく項目。items と分けて持ち、別のセッションへ移って戻っても隠したままにする。
const sending = atom(
  { plugin: "session-questions", key: "sending" } as const,
  [],
);

// 消したことを、まだ $.store に保存できていない項目。$.store から読み直したときに、もう一度表示しないために使う。
const removed = atom(
  { plugin: "session-questions", key: "removed" } as const,
  [],
);

// 足したことを、まだ $.store に保存できていない項目。$.store から読み直したときに、一覧へ足し合わせるために使う。
const added = atom({ plugin: "session-questions", key: "added" } as const, []);

// 投稿を待ったままワーカーが起動し直されても $.state は残る。前のモジュールの印を無視して、質問を表示に戻す。
const INSTANCE = Math.random().toString(36).slice(2);

// $.state はセッションの実行中しか残らず、$.store はアプリを再起動しても残るので、
// 各セッションの一覧をセッションの id をキーにして $.store にも書いておく。
function storeKey(sessionId: string): string {
  return `items:${sessionId}`;
}

// 半透明の灰色なら、ライトとダークのどちらのテーマでも見出しの文字が読める。
const HEADING_BACKGROUND = "rgba(128, 128, 128, 0.2)";

const KIND_LABEL: Record<ItemKind, string> = {
  question: "質問",
  todo: "やること",
};

function shown(list: readonly Item[], waiting: readonly Sending[]): Item[] {
  return list.filter(
    (one) => !waiting.some((x) => x.id === one.id && x.by === INSTANCE),
  );
}

function describe(visible: readonly Item[]): string {
  if (visible.length === 0) return "未回答の質問とやることはありません。";
  return visible
    .map((one) => `- [${one.id}] (${KIND_LABEL[one.kind]}) ${one.title}`)
    .join("\n");
}

// $.store への書き込みが追い越し合うと古い一覧が残るので、書き換えは 1 件ずつ行う。
let writing: Promise<unknown> = Promise.resolve();

type Change = { add?: Item; remove?: Removal };

// visible は list から投稿を待っている項目を除いたもの。unsaved は $.store に保存できなかったとき、
// left は別のセッションの保存から項目を消せなかったときに知らせる文。
type Written = {
  sessionId: string;
  list: Item[];
  visible: Item[];
  unsaved?: string;
  left?: string | undefined;
};

const UNREAD_MESSAGE =
  "保存してある一覧を読み込めませんでした。次に読み込めるまで、保存してある項目は表示されず、それまでにアプリを再起動すると、その間の追加や削除は取り消されます：";

// 1 つのフックの中の read は、順番を待ったあとでも、最初の read のときの値を返す。
// 今の値が要るところでは、古ければ読み直す update にこれを渡して読む。
function unchanged<T>(value: T): T {
  return value;
}

// まだ読み込めていなければ、$.store の一覧と added から gone の項目を除いて items に足し合わせる。
// 読み込めなければ理由を返す。
async function load(
  $: EngineInterface,
  sessionId: string,
  gone: readonly string[],
): Promise<string | undefined> {
  if ((await update($, owner, unchanged)) !== sessionId) {
    // 途中で止まっても読み直せるように、owner を最後に書く。
    await update($, unread, () => true);
    await update($, items, () => []);
    await update($, lastError, () => null);
    await update($, owner, () => sessionId);
  }
  if (!(await update($, unread, unchanged))) return undefined;
  const unsaved = (await update($, added, unchanged))
    .filter((one) => one.sessionId === sessionId)
    .map((one) => one.item);
  // $.store を読み込めなくても、保存できていない項目は表示する。
  await update($, items, (list) => [
    ...list,
    ...unsaved.filter(
      (one) => !gone.includes(one.id) && !list.some((x) => x.id === one.id),
    ),
  ]);
  let stored: unknown;
  try {
    stored = await $.store.get(storeKey(sessionId));
  } catch (error) {
    return reasonOf(error);
  }
  if (Array.isArray(stored)) {
    const saved = (stored as Item[]).filter((one) => !gone.includes(one.id));
    // 足したあと unread を戻す前に止まると、読み直しで同じ項目をもう一度足すことになる。
    await update($, items, (list) => [
      ...saved,
      ...list.filter((one) => !saved.some((x) => x.id === one.id)),
    ]);
  }
  // 回答は投稿できて読み込みに失敗したときのエラーは、途中にこの文が入る。
  await update($, lastError, (message) =>
    message?.includes(UNREAD_MESSAGE) ? null : message,
  );
  await update($, absent, () => stored === undefined);
  await update($, unread, () => false);
  return undefined;
}

// sessionId の保存に合わせて、isSettled の追加と、その id の削除の記録を消す。
async function forget(
  $: EngineInterface,
  sessionId: string,
  isSettled: (one: Addition) => boolean,
): Promise<void> {
  try {
    await update($, added, (all) => all.filter((one) => !isSettled(one)));
  } catch {
    // 消した項目を added に残したまま removed から外すと復活するので、両方残して次の保存で消す。
    return;
  }
  await update($, removed, (all) =>
    all.filter((one) => one.sessionId !== sessionId),
  );
}

// 保存できなかった追加を記録する。項目は items にあるので、記録に失敗しても追加は失敗にしない。
async function remember(
  $: EngineInterface,
  sessionId: string,
  item: Item | undefined,
): Promise<void> {
  if (item === undefined) return;
  await update($, added, (all) => [...all, { sessionId, item }]).catch(
    () => {},
  );
}

// 表示していないセッションの保存から、消した項目を除く。除けなかったら知らせる文を返す。
async function removeStored(
  $: EngineInterface,
  sessionId: string,
  gone: readonly string[],
): Promise<string | undefined> {
  const key = storeKey(sessionId);
  try {
    const stored: unknown = await $.store.get(key);
    if (Array.isArray(stored)) {
      const saved = stored as Item[];
      const rest = saved.filter((one) => !gone.includes(one.id));
      if (rest.length === 0) await $.store.delete(key);
      else if (rest.length < saved.length) await $.store.set(key, rest);
    }
  } catch (error) {
    return `前のセッションの保存から項目を消せませんでした。前のセッションに戻ると、この項目がもう一度表示されることがあります：${reasonOf(error)}`;
  }
  return undefined;
}

// 保存に失敗しても $.state は書き換わっているので、例外にせず知らせる文を返す。
function write($: EngineInterface, change: Change = {}): Promise<Written> {
  const written = writing.then(async () => {
    const { add, remove } = change;
    // このあとで失敗しても次の書き換えで消せるように、最初に記録する。
    const unsavedRemovals = await update($, removed, (all) =>
      remove ? [...all, remove] : all,
    );
    const gone = unsavedRemovals.map((one) => one.id);
    const sessionId = await $.session.id();
    const other =
      remove && remove.sessionId !== sessionId ? remove.sessionId : undefined;
    const left =
      other === undefined ? undefined : await removeStored($, other, gone);
    const failure = await load($, sessionId, gone);
    // load が items を切り替える前に止まると、前の id に戻ったときに、消した項目の残る items を保存してしまう。
    if (other !== undefined && left === undefined) {
      await forget($, other, (one) => gone.includes(one.item.id));
    }
    const list = await update($, items, (list) =>
      [...list, ...(add ? [add] : [])].filter((one) => !gone.includes(one.id)),
    );
    if (list.length === 0) await update($, bandExpanded, () => false);
    const visible = shown(list, await update($, sending, unchanged));
    const result: Written = { sessionId, list, visible, left };
    if (failure !== undefined) {
      await remember($, sessionId, add);
      return { ...result, unsaved: `${UNREAD_MESSAGE}${failure}` };
    }
    const key = storeKey(sessionId);
    try {
      // 投稿を待っている項目も保存し、待つ間にアプリが終了しても戻るようにする。
      if (list.length > 0) {
        // 失敗を返した set も書き込んでいることがあるので、呼ぶ前に書き換える。
        await update($, absent, () => false);
        await $.store.set(key, list);
      } else if (!(await update($, absent, unchanged))) {
        await $.store.delete(key);
      }
    } catch (error) {
      await remember($, sessionId, add);
      // 次に保存できれば一覧全体が書かれるので、その後もこの文が誤りにならない書き方にする。
      const unsaved = `一覧を保存できませんでした。次に保存できるまでにアプリを再起動すると、保存できていない追加や削除は取り消されます：${reasonOf(error)}`;
      return { ...result, unsaved };
    }
    // 書けなくても、次の空の一覧で delete をもう一度呼ぶだけで済む。
    if (list.length === 0) {
      await update($, absent, () => true).catch(() => {});
    }
    await forget($, sessionId, (one) => one.sessionId === sessionId);
    return result;
  });
  writing = written.catch(() => {});
  return written;
}

function problemsOf({ left, unsaved }: Written): string[] {
  return [left, unsaved].filter((one) => one !== undefined);
}

function describeWritten(written: Written): string {
  return [describe(written.visible), ...problemsOf(written)].join("\n");
}

function toolResult(done: string, written: Written) {
  return { result: `${done}\n${describeWritten(written)}` };
}

async function showPane(
  $: EngineInterface,
  visible: readonly Item[],
): Promise<void> {
  $.ui.status(undefined);
  if (visible.length === 0) await $.ui.close({ id: PANE });
  else void $.ui.open({ id: PANE, title: TITLE });
}

async function sync($: EngineInterface): Promise<Written> {
  const written = await write($);
  // /questions やエラーの表示で開いているペインは、一覧が空でも閉じない。
  if (written.visible.length > 0) await showPane($, written.visible);
  if (written.unsaved !== undefined) await report($, written.unsaved);
  return written;
}

// session.start が来ないまま session id が変わることもある（/clear など）。
async function current($: EngineInterface): Promise<Written> {
  const sessionId = await $.session.id();
  const isOwned = (await read($, owner)) === sessionId;
  if (!isOwned || (await read($, unread))) return sync($);
  const list = await read($, items);
  return { sessionId, list, visible: shown(list, await read($, sending)) };
}

async function save($: EngineInterface, change: Change): Promise<Written> {
  const written = await write($, change);
  await showPane($, written.visible);
  // 前のセッションの失敗なので、今のセッションの一覧の上には残さない。
  if (written.left !== undefined) $.ui.toast(written.left);
  if (written.unsaved !== undefined) await report($, written.unsaved);
  return written;
}

async function report($: EngineInterface, message: string): Promise<void> {
  await update($, lastError, () => message);
  $.ui.toast(message);
  void $.ui.open({ id: PANE, title: TITLE });
}

function reasonOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

// 投稿を待つ間にセッションが変わっていたら、そのセッションの lastError は書き換えない。
async function finishAnswer(
  $: EngineInterface,
  sessionId: string,
  problem?: string,
): Promise<void> {
  const isSameSession = (await read($, owner)) === sessionId;
  if (problem === undefined) {
    if (isSameSession) await update($, lastError, () => null);
  } else if (isSameSession) await report($, problem);
  else $.ui.toast(problem);
}

const MAX_CHOICES = 6;

// 投稿する前に sending に入れて隠すので、投稿が終わる前にもう一度押しても 2 回は投稿されない。
// 項目は投稿できてから消し、投稿できなかったときは表示に戻す。
async function answer(
  $: EngineInterface,
  sessionId: string,
  one: Item,
  choice: string,
): Promise<void> {
  let isClaimed = false;
  const waiting = await update($, sending, (all) => {
    isClaimed = !all.some((x) => x.id === one.id && x.by === INSTANCE);
    return isClaimed ? [...all, { id: one.id, by: INSTANCE }] : all;
  });
  if (!isClaimed) return;
  const release = () =>
    update($, sending, (all) =>
      all.filter((x) => x.id !== one.id || x.by !== INSTANCE),
    );

  let failure: string | undefined;
  try {
    // 前の投稿が終わる直前に押された場合もあるので、sending に入れてから項目が残っているかを見る。
    const list = await update($, items, unchanged);
    if (!list.some((x) => x.id === one.id)) {
      await release();
      return;
    }
    await showPane($, shown(list, waiting));
    const sent = await $.prompt.submit({
      text: `「${one.title}」への回答：${choice}`,
      asUser: true,
    });
    failure = sent.drop;
  } catch (error) {
    failure = reasonOf(error);
  }

  if (failure !== undefined) {
    await release();
    await finishAnswer(
      $,
      sessionId,
      `「${one.title}」への回答を投稿できませんでした：${failure}`,
    );
    return;
  }

  let problems: string[];
  try {
    // 表示は変わらないので、待つ間にユーザーが閉じたペインを開き直さない。
    const written = await write($, { remove: { sessionId, id: one.id } });
    problems = problemsOf(written);
    await release();
  } catch (error) {
    // 項目は次の書き換えで消えるので、それまで表示に戻らないように sending に残す。
    problems = [
      `一覧を更新できませんでした。この質問がもう一度表示されることがあります：${reasonOf(error)}`,
    ];
  }
  await finishAnswer(
    $,
    sessionId,
    problems.length === 0
      ? undefined
      : `「${one.title}」への回答は投稿しましたが、${problems.join("\n")}`,
  );
}

function listView(
  $: EngineInterface,
  {
    Box,
    Text,
    Button,
    Markdown,
  }: Pick<Elements[RenderSurface], "Box" | "Text" | "Button" | "Markdown">,
  sessionId: string,
  list: readonly Item[],
  error: string | null,
) {
  return (
    <Box flexDirection="column" gap={1}>
      {error !== null && (
        <Box flexDirection="column">
          <Text color="red">{error}</Text>
          <Button
            key="clear-error"
            label="エラーを消す"
            onPress={() => update($, lastError, () => null)}
          >
            エラーを消す
          </Button>
        </Box>
      )}
      {list.length === 0 && <Text dimColor>未回答の質問はありません。</Text>}
      {list.map((one) => (
        <Box key={one.id} flexDirection="column">
          <Box backgroundColor={HEADING_BACKGROUND} paddingX={1}>
            <Text bold>
              {KIND_LABEL[one.kind]}：{one.title}
            </Text>
          </Box>
          {one.body && <Markdown key={`body-${one.id}`} text={one.body} />}
          <Box gap={1} flexWrap="wrap">
            {one.kind === "question" &&
              one.choices?.map((choice, i) => (
                <Button
                  key={`choice-${one.id}-${i}`}
                  label={choice}
                  onPress={() => answer($, sessionId, one, choice)}
                >
                  {choice}
                </Button>
              ))}
            <Button
              key={`done-${one.id}`}
              label={one.kind === "todo" ? "済んだ" : "回答済み"}
              onPress={() => save($, { remove: { sessionId, id: one.id } })}
            >
              {one.kind === "todo" ? "済んだ" : "回答済み"}
            </Button>
          </Box>
        </Box>
      ))}
    </Box>
  );
}

async function visibleItems(
  $: EngineInterface,
): Promise<{ sessionId: string; list: Item[] }> {
  return {
    // null になるのは一覧が空のときだけで、そのときは sessionId を使うボタンを描かない。
    sessionId: (await read($, owner)) ?? "",
    list: shown(await read($, items), await read($, sending)),
  };
}

export const register: Register = (on) => {
  on("session.start", async ($, e, next) => {
    await $.tool.register({
      name: TOOL,
      description: [
        'このセッションでユーザーに求めた判断・許可・確認（kind: "question"）と、',
        'このセッションで片づけるやること（kind: "todo"）の一覧を管理する。',
        "一覧はデスクトップアプリのチャット横のペイン「このセッションの質問」に表示される。",
        'action "add": title（必須）と body・kind を渡して 1 件足す。返る id を控える。',
        "body は Markdown で書ける（リスト・強調・コード・リンクなど）。title と choices はプレーンテキストで表示される。",
        "質問には choices（回答の選択肢、短い文の配列）も渡せる。ペインに選択肢ごとのボタンが出て、",
        "ユーザーが押すとその回答がチャットに投稿され、項目は自動で消える（resolve は要らない）。",
        'action "resolve": id を渡して 1 件消す（ユーザーが答えた、やることが済んだとき）。',
        'action "list": 今の一覧を返す。',
        "",
        "使う場面：",
        "- 返事待ちとやることは、応答に書いただけで終わらせず、生まれたセッションでここに登録する。セッションをまたいだ一覧は作らない。",
        '- kind "question"：ユーザーに求めた判断・許可・確認と、ユーザー自身にしてもらう作業（トークンの更新など）。',
        "  body は、会話をさかのぼらなくても判断できる内容にする。決まりや運用に触れるときは、出どころ（ファイルのパスと節の名前）も書く。",
        "  質問は応答の最後と wrap_up にも書く。ペインは忘れないための一覧で、応答の代わりにしない。",
        '  ユーザーが答えたら resolve する。決まったが未着手の作業は、下の kind "todo" の決まりに従う。',
        '- kind "todo"：デフォルトブランチにあるコードへの指摘や残った作業は GitHub issue にし、ここには入れない。ここに入れるのは次のもの。',
        "  未マージの PR のマージ後にやる作業。PR を作ったセッションで登録し、body に PR 番号と作業の中身を書く。済むまでそのセッションをアーカイブしない。マージを確かめたら、作業するか issue にして resolve する。",
        "  GitHub リポジトリがない場所（~/.claude の設定など）での作業。済んだら resolve する。",
        '- 未マージの PR への指摘は、その PR で直す。直すか迷うものは kind "question" にする。',
        "- 子セッションで生まれた項目は、その子セッションで登録する。親のセッションに書き写さない。サブエージェントは自分のセッションを持たないので、項目を親に返し、親が登録する。",
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "resolve", "list"] },
          kind: { type: "string", enum: ["question", "todo"] },
          title: { type: "string", description: "一覧に出す 1 行の要約" },
          body: {
            type: "string",
            description:
              "現状・案・推奨・選択肢など、判断に要る内容。Markdown で書ける",
          },
          choices: {
            type: "array",
            items: { type: "string" },
            maxItems: MAX_CHOICES,
            description:
              "質問の回答の選択肢。ペインにボタンとして出て、押すとチャットに投稿される",
          },
          id: { type: "string", description: "resolve で消す項目の id" },
        },
        required: ["action"],
      },
      isDeferred: false,
    });
    await $.command.register({
      name: "questions",
      description: "このセッションの未回答の質問とやることをペインに表示する",
    });

    // このセッションが書いた $.state は、保存に失敗していても $.store より新しいので、保存し直す。
    await sync($);

    return next(e);
  });

  on("command.run", { command: "questions" }, async ($) => {
    await $.ui.open({ id: PANE, title: TITLE });
    return { text: describeWritten(await current($)) };
  });

  on("tool.call", { tool: "mcp__session-questions__items" }, async ($, e) => {
    const input = e as unknown as {
      action?: string;
      kind?: ItemKind;
      title?: string;
      body?: string;
      choices?: unknown;
      id?: string;
    };

    if (input.action === "add") {
      if (typeof input.title !== "string" || !input.title) {
        return { deny: "add には文字列の title が要ります。" };
      }
      if (input.body !== undefined && typeof input.body !== "string") {
        return { deny: "body は文字列にしてください。" };
      }
      const choices = input.choices ?? [];
      if (
        !Array.isArray(choices) ||
        !choices.every((c) => typeof c === "string" && c.trim() !== "")
      ) {
        return { deny: "choices は空でない文字列の配列にしてください。" };
      }
      if (choices.length > MAX_CHOICES) {
        return { deny: `choices は ${MAX_CHOICES} 件までです。` };
      }
      if (choices.length > 0 && input.kind === "todo") {
        return {
          deny: 'choices は kind "question" の項目にだけ付けられます。',
        };
      }
      const item: Item = {
        id: Math.random().toString(36).slice(2, 8),
        kind: input.kind === "todo" ? "todo" : "question",
        title: input.title,
        ...(input.body ? { body: input.body } : {}),
        ...(choices.length > 0 ? { choices: choices as string[] } : {}),
        createdAt: new Date().toISOString(),
      };
      const written = await save($, { add: item });
      return toolResult(`id ${item.id} で追加しました。`, written);
    }

    if (input.action === "resolve") {
      const before = await current($);
      const found = before.list.find((one) => one.id === input.id);
      if (!found) {
        return {
          deny: `id ${input.id} の項目はありません。\n${describeWritten(before)}`,
        };
      }
      // 順番を待つ間に session id が変わっても、確かめた一覧のセッションから消す。
      const written = await save($, {
        remove: { sessionId: before.sessionId, id: found.id },
      });
      return toolResult(`id ${found.id} を消しました。`, written);
    }

    if (input.action === "list") {
      return { result: describeWritten(await current($)) };
    }

    return { deny: "action は add・resolve・list のどれかです。" };
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const { sessionId, list } = await visibleItems($);
    if (e.props.hasSurvey || list.length === 0) return next(e);

    const ui = $.ui.resolve(e);
    const { Box, Button, Text } = ui;
    const questions = list.filter((one) => one.kind === "question").length;
    const todos = list.length - questions;
    const isExpanded = await read($, bandExpanded);

    return (
      <Box flexDirection="column" gap={1}>
        <Box>
          <Text dimColor>
            返事待ち {questions} 件・やること {todos} 件{" "}
          </Text>
          <Button
            key="toggle"
            label={isExpanded ? "一覧を閉じる" : "一覧を表示"}
            onPress={() => update($, bandExpanded, (expanded) => !expanded)}
          />
        </Box>
        {isExpanded &&
          listView($, ui, sessionId, list, await read($, lastError))}
      </Box>
    );
  });

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const { sessionId, list } = await visibleItems($);
    const error = await read($, lastError);
    return listView($, $.ui.resolve(e), sessionId, list, error);
  });
};
