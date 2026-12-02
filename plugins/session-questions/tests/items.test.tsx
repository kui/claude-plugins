import { expect, test } from "claude-code/testing";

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
