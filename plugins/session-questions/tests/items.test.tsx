import { expect, test } from "claude-code/testing";
import type { TestBody } from "claude-code/testing";

const PANE = {
  plugin: "session-questions",
  component: "Pane",
  requestId: "session-questions",
  props: {
    title: "このセッションの質問",
    isFocused: false,
    bodyColumns: 40,
    placement: "dock",
    scroll: { offset: 0, bodyRows: 20 },
    view: {},
  },
} as const;

const TOOL = "mcp__session-questions__items";

test("質問を足すとペインに出て、resolve で消える", async ($, on) => {
  on("command.register", () => ({ value: { command: "questions" } }));
  on("tool.register", () => ({ value: { tool: "items" } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("store.set", () => ({ value: undefined }));
  on("store.get", () => ({ value: undefined }));
  on("ui.close", () => ({ value: undefined }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: "s1" }));
  on("store.delete", () => ({ value: undefined }));

  await $.session.start({ cwd: "/", surface: "desktop", isInteractive: true });

  const added = await $.tool.call({
    tool: TOOL,
    action: "add",
    title: "retry の回数を決める",
    body: "案：3 回",
  } as never);
  const text = String((added as { result?: unknown }).result);
  const id = /id (\w+) で追加/.exec(text)?.[1];
  expect(id).toBeTruthy();

  let ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text", text: /retry/ }))?.text).toBe(
    "質問：retry の回数を決める",
  );
  await ui.unmount();

  await $.tool.call({ tool: TOOL, action: "resolve", id } as never);

  ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text" }))?.text).toBe(
    "未回答の質問はありません。",
  );
  await ui.unmount();
});

test("セッションを開き直すと、保存した一覧が戻る", async ($, on) => {
  on("command.register", () => ({ value: { command: "questions" } }));
  on("tool.register", () => ({ value: { tool: "items" } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: "s1" }));
  on("store.delete", () => ({ value: undefined }));
  on("store.get", () => ({
    value: [
      {
        id: "a1",
        kind: "todo",
        title: "PR 34 のマージ後に上げる",
        createdAt: "2026-12-02",
      },
    ],
  }));
  on("store.set", () => ({ value: undefined }));

  await $.session.start({ cwd: "/", surface: "desktop", isInteractive: true });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text", text: /PR 34/ }))?.text).toBe(
    "やること：PR 34 のマージ後に上げる",
  );
  await ui.unmount();
});

test("プロンプトの上の帯のボタンでペインを開く", async ($, on) => {
  const opened: string[] = [];
  on("command.register", () => ({ value: { command: "questions" } }));
  on("tool.register", () => ({ value: { tool: "items" } }));
  on("ui.open", (_, e) => {
    opened.push((e as { id: string }).id);
    return { value: { isPlaced: true } };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: "s1" }));
  on("store.get", () => ({
    value: [
      { id: "a1", kind: "question", title: "Q", createdAt: "2026-12-02" },
    ],
  }));
  on("store.set", () => ({ value: undefined }));

  await $.session.start({ cwd: "/", surface: "desktop", isInteractive: true });
  opened.length = 0;

  const ui = await $.ui.mount({
    plugin: "session-questions",
    component: "AbovePrompt",
    surface: "desktop",
    props: { hasSurvey: false, isCollapsed: false, isWorking: false },
  } as never);
  expect((await ui.find({ type: "Text", text: /返事待ち/ }))?.text).toBe(
    "返事待ち 1 件・やること 0 件 ",
  );
  await ui.press({ key: "open" });
  expect(opened).toEqual(["session-questions"]);
  await ui.unmount();
});

async function startWithChoices(
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
): Promise<string> {
  on("command.register", () => ({ value: { command: "questions" } }));
  on("tool.register", () => ({ value: { tool: "items" } }));
  on("ui.open", () => ({ value: { isPlaced: true } }));
  on("ui.close", () => ({ value: undefined }));
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => ({ value: "s1" }));
  on("store.get", () => ({ value: undefined }));
  on("store.set", () => ({ value: undefined }));
  on("store.delete", () => ({ value: undefined }));

  await $.session.start({ cwd: "/", surface: "desktop", isInteractive: true });
  const added = await $.tool.call({
    tool: TOOL,
    action: "add",
    title: "retry の回数",
    choices: ["3 回", "5 回"],
  } as never);
  const id = /id (\w+) で追加/.exec(
    String((added as { result?: unknown }).result),
  )?.[1];
  expect(id).toBeTruthy();
  return id ?? "";
}

test("選択肢のボタンを押すと回答がチャットに投稿され、項目が消える", async ($, on) => {
  const sent: unknown[] = [];
  on("prompt.submit", (_, e) => {
    sent.push(e);
    return { text: (e as { text: string }).text };
  });
  const id = await startWithChoices($, on);

  let ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${id}-1` });
  await ui.unmount();

  expect(sent).toHaveLength(1);
  expect(sent[0]).toMatchObject({
    text: "「retry の回数」への回答：5 回",
    origin: { kind: "plugin", asUser: true },
  });

  ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text" }))?.text).toBe(
    "未回答の質問はありません。",
  );
  await ui.unmount();
});

test("投稿が断られたら項目を残す", async ($, on) => {
  const toasts: string[] = [];
  on("prompt.submit", () => ({ drop: "stopped" }));
  on("ui.toast", (_, e) => {
    toasts.push(String((e as { text?: unknown }).text));
    return { value: undefined };
  });
  const id = await startWithChoices($, on);

  let ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${id}-0` });
  await ui.unmount();
  expect(toasts).toEqual(["回答を投稿できませんでした：stopped"]);

  ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text", text: /retry/ }))?.text).toBe(
    "質問：retry の回数",
  );
  await ui.unmount();
});

test("choices が文字列の配列でなければ断る", async ($, on) => {
  await startWithChoices($, on);
  const res = await $.tool.call({
    tool: TOOL,
    action: "add",
    title: "Q",
    choices: ["", 1],
  } as never);
  expect((res as { deny?: string }).deny).toBe(
    "choices は空でない文字列の配列にしてください。",
  );
});

test("投稿が終わる前にもう一度押しても、回答は 1 回だけ投稿される", async ($, on) => {
  const sent: string[] = [];
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  on("prompt.submit", async (_, e) => {
    const { text } = e as { text: string };
    sent.push(text);
    await gate;
    return { text };
  });
  const id = await startWithChoices($, on);

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const first = ui.press({ key: `choice-${id}-0` });
  const second = ui.press({ key: `choice-${id}-1` });
  release();
  await Promise.allSettled([first, second]);
  await ui.unmount();

  expect(sent).toEqual(["「retry の回数」への回答：3 回"]);
});

test("choices は question に 6 件までしか付けられない", async ($, on) => {
  await startWithChoices($, on);
  const deny = async (input: object) =>
    (
      (await $.tool.call({ tool: TOOL, action: "add", ...input } as never)) as {
        deny?: string;
      }
    ).deny;

  expect(
    await deny({ title: "Q", choices: ["1", "2", "3", "4", "5", "6", "7"] }),
  ).toBe("choices は 6 件までです。");
  expect(await deny({ title: "T", kind: "todo", choices: ["a"] })).toBe(
    'choices は kind "question" の項目にだけ付けられます。',
  );
});
