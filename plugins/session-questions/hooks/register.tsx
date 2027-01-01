import { atom, read, update } from "claude-code";
import type {
  Elements,
  EngineInterface,
  Register,
  RenderSurface,
} from "claude-code";

import type { Item, ItemKind } from "../types";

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

function shown(list: readonly Item[]): Item[] {
  return list.filter((one) => !one.sending);
}

function describe(list: readonly Item[]): string {
  const visible = shown(list);
  if (visible.length === 0) return "未回答の質問とやることはありません。";
  return visible
    .map((one) => `- [${one.id}] (${KIND_LABEL[one.kind]}) ${one.title}`)
    .join("\n");
}

function withoutSending(one: Item): Item {
  const copy = { ...one };
  delete copy.sending;
  return copy;
}

// $.store への書き込みが追い越し合うと古い一覧が残るので、書き換えは 1 件ずつ行う。
let writing: Promise<unknown> = Promise.resolve();

// unsaved は $.store に保存できなかったときに知らせる文。
type Written = { list: Item[]; unsaved?: string };

// failure は読み込めなかった理由。isEmpty は、読み込んだ結果、保存した一覧がなかったこと。
type Loaded = { failure?: string; isEmpty?: boolean };

const UNREAD_MESSAGE =
  "保存してある一覧を読み込めませんでした。次に読み込めるまで、保存してある項目は表示されず、それまでにアプリを再起動すると、その間の追加や削除は取り消されます：";

// 1 つのフックの中の read は、順番を待ったあとでも、最初の read のときの値を返す。
// 今の値が要るところでは、古ければ読み直す update にこれを渡して読む。
function unchanged<T>(value: T): T {
  return value;
}

// まだ読み込めていなければ、$.store の一覧を items に足し合わせる。
async function load($: EngineInterface, sessionId: string): Promise<Loaded> {
  if ((await update($, owner, unchanged)) !== sessionId) {
    // 途中で止まっても読み直せるように、owner を最後に書く。
    await update($, unread, () => true);
    await update($, items, () => []);
    await update($, lastError, () => null);
    await update($, owner, () => sessionId);
  }
  if (!(await update($, unread, unchanged))) return {};
  let stored: unknown;
  try {
    stored = await $.store.get(storeKey(sessionId));
  } catch (error) {
    return { failure: reasonOf(error) };
  }
  if (Array.isArray(stored)) {
    const saved = stored as Item[];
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
  await update($, unread, () => false);
  return { isEmpty: stored === undefined };
}

// 表示していないセッションの保存から項目を消す。消せなかったら理由を返す。
async function removeStored(
  $: EngineInterface,
  sessionId: string,
  id: string,
): Promise<string | undefined> {
  const key = storeKey(sessionId);
  try {
    const stored: unknown = await $.store.get(key);
    if (!Array.isArray(stored)) return undefined;
    const saved = stored as Item[];
    const rest = saved.filter((one) => one.id !== id);
    if (rest.length === saved.length) return undefined;
    if (rest.length === 0) await $.store.delete(key);
    else await $.store.set(key, rest);
  } catch (error) {
    return reasonOf(error);
  }
  return undefined;
}

// $.store には投稿を待っている項目も残し、待つ間にアプリが終了しても戻るようにする。
// 保存に失敗しても $.state は書き換わっているので、例外にせず知らせる文を返す。
function write(
  $: EngineInterface,
  fn: (list: Item[]) => Item[],
  before?: (sessionId: string) => Promise<void>,
): Promise<Written> {
  const written = writing.then(async () => {
    const sessionId = await $.session.id();
    await before?.(sessionId);
    const { failure, isEmpty } = await load($, sessionId);
    const list = await update($, items, (list) => fn([...list]));
    if (list.length === 0) await update($, bandExpanded, () => false);
    if (failure !== undefined) {
      return { list, unsaved: `${UNREAD_MESSAGE}${failure}` };
    }
    const key = storeKey(sessionId);
    try {
      if (list.length === 0) {
        if (!isEmpty) await $.store.delete(key);
      } else await $.store.set(key, list.map(withoutSending));
    } catch (error) {
      // 次に保存できれば一覧全体が書かれるので、その後もこの文が誤りにならない書き方にする。
      const unsaved = `一覧を保存できませんでした。次に保存できるまでにアプリを再起動すると、保存できていない追加や削除は取り消されます：${reasonOf(error)}`;
      return { list, unsaved };
    }
    return { list };
  });
  writing = written.catch(() => {});
  return written;
}

function describeWritten({ list, unsaved }: Written): string {
  return unsaved === undefined
    ? describe(list)
    : `${describe(list)}\n${unsaved}`;
}

function toolResult(done: string, written: Written) {
  return { result: `${done}\n${describeWritten(written)}` };
}

async function showPane($: EngineInterface, list: Item[]): Promise<void> {
  $.ui.status(undefined);
  if (shown(list).length === 0) await $.ui.close({ id: PANE });
  else void $.ui.open({ id: PANE, title: TITLE });
}

async function sync($: EngineInterface): Promise<Written> {
  const written = await write($, (list) => list);
  // /questions やエラーの表示で開いているペインは、一覧が空でも閉じない。
  if (shown(written.list).length > 0) await showPane($, written.list);
  if (written.unsaved !== undefined) await report($, written.unsaved);
  return written;
}

// session.start が来ないまま session id が変わることもある（/clear など）。
async function current($: EngineInterface): Promise<Written> {
  const isOwned = (await read($, owner)) === (await $.session.id());
  if (!isOwned || (await read($, unread))) return sync($);
  return { list: await read($, items) };
}

async function save(
  $: EngineInterface,
  fn: (list: Item[]) => Item[],
): Promise<Written> {
  const written = await write($, fn);
  await showPane($, written.list);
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

function remove($: EngineInterface, id: string): Promise<Written> {
  return save($, (list) => list.filter((one) => one.id !== id));
}

// 投稿を待つ間にセッションが変わっていたら、そのセッションの lastError は書き換えない。
async function finishAnswer(
  $: EngineInterface,
  sessionId: string | null,
  problem?: string,
): Promise<void> {
  const isSameSession = (await read($, owner)) === sessionId;
  if (problem === undefined) {
    if (isSameSession) await update($, lastError, () => null);
  } else if (isSameSession) await report($, problem);
  else $.ui.toast(problem);
}

const MAX_CHOICES = 6;

// 投稿する前に項目に sending を付けて隠すので、投稿が終わる前にもう一度押しても答える項目がない。
// 項目は投稿できてから消し、投稿できなかったときは sending を外して表示に戻す。
async function answer(
  $: EngineInterface,
  one: Item,
  choice: string,
): Promise<void> {
  const sessionId = await read($, owner);
  let claimed = false;
  // 印を付けても $.store に書く内容は変わらないので、ここでは保存しない。
  const marked = await update($, items, (list) => {
    claimed = shown(list).some((x) => x.id === one.id);
    return list.map((x) => (x.id === one.id ? { ...x, sending: true } : x));
  });
  if (!claimed) return;

  let failure: string | undefined;
  try {
    await showPane($, marked);
    const sent = await $.prompt.submit({
      text: `「${one.title}」への回答：${choice}`,
      asUser: true,
    });
    failure = sent.drop;
  } catch (error) {
    failure = reasonOf(error);
  }

  if (failure === undefined) {
    const problems: string[] = [];
    try {
      // 表示は変わらないので、待つ間にユーザーが閉じたペインを開き直さない。
      const written = await write(
        $,
        (list) => list.filter((x) => x.id !== one.id),
        async (currentId) => {
          // 待つ間に session id が変わっていたら、質問は前の id の保存に残っている。
          if (sessionId === null || sessionId === currentId) return;
          const left = await removeStored($, sessionId, one.id);
          if (left === undefined) return;
          problems.push(
            `前のセッションの保存から質問を消せませんでした。前のセッションに戻ると、この質問がもう一度表示されます：${left}`,
          );
        },
      );
      if (written.unsaved !== undefined) problems.push(written.unsaved);
    } catch (error) {
      problems.push(
        `一覧を更新できませんでした。この質問がもう一度表示されることがあります：${reasonOf(error)}`,
      );
    }
    await finishAnswer(
      $,
      sessionId,
      problems.length === 0
        ? undefined
        : `「${one.title}」への回答は投稿しましたが、${problems.join("\n")}`,
    );
    return;
  }
  // 印を外しても $.store に書く内容は変わらないので、ここでも保存しない。
  await update($, items, (list) =>
    list.map((x) => (x.id === one.id ? withoutSending(x) : x)),
  );
  await finishAnswer(
    $,
    sessionId,
    `「${one.title}」への回答を投稿できませんでした：${failure}`,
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
                  onPress={() => answer($, one, choice)}
                >
                  {choice}
                </Button>
              ))}
            <Button
              key={`done-${one.id}`}
              label={one.kind === "todo" ? "済んだ" : "回答済み"}
              onPress={() => remove($, one.id)}
            >
              {one.kind === "todo" ? "済んだ" : "回答済み"}
            </Button>
          </Box>
        </Box>
      ))}
    </Box>
  );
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
      const written = await save($, (list) => [...list, item]);
      return toolResult(`id ${item.id} で追加しました。`, written);
    }

    if (input.action === "resolve") {
      const before = await current($);
      if (!before.list.some((one) => one.id === input.id)) {
        return {
          deny: `id ${input.id} の項目はありません。\n${describeWritten(before)}`,
        };
      }
      const written = await remove($, input.id ?? "");
      return toolResult(`id ${input.id} を消しました。`, written);
    }

    if (input.action === "list") {
      return { result: describeWritten(await current($)) };
    }

    return { deny: "action は add・resolve・list のどれかです。" };
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const list = shown(await read($, items));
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
        {isExpanded && listView($, ui, list, await read($, lastError))}
      </Box>
    );
  });

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const list = shown(await read($, items));
    return listView($, $.ui.resolve(e), list, await read($, lastError));
  });
};
