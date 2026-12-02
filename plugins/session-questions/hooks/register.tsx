import { atom, read, update } from "claude-code";
import type { EngineInterface, Register } from "claude-code";

import type { Item, ItemKind } from "../types";

const PANE = "session-questions";
const TITLE = "このセッションの質問";
const TOOL = "items";

const items = atom({ plugin: "session-questions", key: "items" } as const, [], {
  shape: "items-1",
});

// $.state lasts only while the session runs; $.store survives an app restart,
// so each session's list is mirrored there under its own id.
async function storeKey($: EngineInterface): Promise<string> {
  return `items:${await $.session.id()}`;
}

const KIND_LABEL: Record<ItemKind, string> = {
  question: "質問",
  todo: "やること",
};

function describe(list: readonly Item[]): string {
  if (list.length === 0) return "未回答の質問とやることはありません。";
  return list
    .map((one) => `- [${one.id}] (${KIND_LABEL[one.kind]}) ${one.title}`)
    .join("\n");
}

async function save(
  $: EngineInterface,
  fn: (list: Item[]) => Item[],
): Promise<Item[]> {
  await update($, items, (list) => fn([...list]));
  const list: Item[] = await read($, items);
  const key = await storeKey($);
  if (list.length === 0) await $.store.delete(key);
  else await $.store.set(key, list);
  $.ui.status(undefined);
  if (list.length === 0) await $.ui.close({ id: PANE });
  else void $.ui.open({ id: PANE, title: TITLE });
  return list;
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
        'action "resolve": id を渡して 1 件消す（ユーザーが答えた、やることが済んだとき）。',
        'action "list": 今の一覧を返す。',
      ].join("\n"),
      inputSchema: {
        type: "object",
        properties: {
          action: { type: "string", enum: ["add", "resolve", "list"] },
          kind: { type: "string", enum: ["question", "todo"] },
          title: { type: "string", description: "一覧に出す 1 行の要約" },
          body: {
            type: "string",
            description: "現状・案・推奨・選択肢など、判断に要る内容",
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

    const stored = await $.store.get(await storeKey($));
    if (Array.isArray(stored) && stored.length > 0) {
      await save($, () => stored as Item[]);
    }

    return next(e);
  });

  on("command.run", { command: "questions" }, async ($) => {
    await $.ui.open({ id: PANE, title: TITLE });
    return { text: describe(await read($, items)) };
  });

  on("tool.call", { tool: "mcp__session-questions__items" }, async ($, e) => {
    const input = e as unknown as {
      action?: string;
      kind?: ItemKind;
      title?: string;
      body?: string;
      id?: string;
    };

    if (input.action === "add") {
      if (!input.title) return { deny: "add には title が要ります。" };
      const item: Item = {
        id: Math.random().toString(36).slice(2, 8),
        kind: input.kind === "todo" ? "todo" : "question",
        title: input.title,
        ...(input.body ? { body: input.body } : {}),
        createdAt: new Date().toISOString(),
      };
      const list = await save($, (list) => [...list, item]);
      return { result: `id ${item.id} で追加しました。\n${describe(list)}` };
    }

    if (input.action === "resolve") {
      const current: Item[] = await read($, items);
      if (!current.some((one) => one.id === input.id)) {
        return {
          deny: `id ${input.id} の項目はありません。\n${describe(current)}`,
        };
      }
      const list = await save($, (list) =>
        list.filter((one) => one.id !== input.id),
      );
      return { result: `id ${input.id} を消しました。\n${describe(list)}` };
    }

    if (input.action === "list") {
      return { result: describe(await read($, items)) };
    }

    return { deny: "action は add・resolve・list のどれかです。" };
  });

  on("ui.render", { component: "AbovePrompt" }, async ($, e, next) => {
    const list: Item[] = await read($, items);
    if (e.props.hasSurvey || list.length === 0) return next(e);

    const { Box, Button, Text } = $.ui.resolve(e);
    const questions = list.filter((one) => one.kind === "question").length;
    const todos = list.length - questions;

    return (
      <Box>
        <Text dimColor>
          返事待ち {questions} 件・やること {todos} 件{" "}
        </Text>
        <Button
          key="open"
          label="ペインを開く"
          onPress={() => $.ui.open({ id: PANE, title: TITLE, focus: true })}
        />
      </Box>
    );
  });

  on("ui.render", { component: "Pane", requestId: PANE }, async ($, e) => {
    const { Box, Text, Button } = $.ui.resolve(e);
    const list: Item[] = await read($, items);

    return (
      <Box flexDirection="column" gap={1}>
        {list.length === 0 && <Text dimColor>未回答の質問はありません。</Text>}
        {list.map((one) => (
          <Box key={one.id} flexDirection="column">
            <Text bold>
              {KIND_LABEL[one.kind]}：{one.title}
            </Text>
            {one.body && <Text>{one.body}</Text>}
            <Button
              label={one.kind === "todo" ? "済んだ" : "回答済み"}
              onPress={() => save($, (l) => l.filter((x) => x.id !== one.id))}
            >
              {one.kind === "todo" ? "済んだ" : "回答済み"}
            </Button>
          </Box>
        ))}
      </Box>
    );
  });
};
