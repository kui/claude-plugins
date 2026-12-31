import { expect, mock, test } from "claude-code/testing";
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

// テストで起こす失敗と、途中で変える session id。
type Faults = {
  set?: boolean;
  delete?: boolean;
  close?: boolean;
  sessionId?: string;
  sessionIdFails?: boolean;
};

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
    body: "案：**3 回**",
  } as never);
  const text = String((added as { result?: unknown }).result);
  const id = /id (\w+) で追加/.exec(text)?.[1];
  expect(id).toBeTruthy();

  let ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect((await ui.find({ type: "Text", text: /retry/ }))?.text).toBe(
    "質問：retry の回数を決める",
  );
  expect((await ui.find({ type: "Markdown" }))?.text).toBe("案：**3 回**");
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

function mountBand($: Parameters<TestBody>[0]) {
  return $.ui.mount({
    plugin: "session-questions",
    component: "AbovePrompt",
    surface: "desktop",
    props: { hasSurvey: false, isCollapsed: false, isWorking: false },
  } as never);
}

test("帯のボタンで一覧を広げたり閉じたりでき、ペインは開かない", async ($, on) => {
  const pane = hookSession(on);
  fakeStore(on);
  await start($);
  await add($, { title: "Q", choices: ["yes"] });
  await $.tool.call({
    tool: TOOL,
    action: "add",
    kind: "todo",
    title: "T",
    body: "**本文**",
  } as never);
  pane.length = 0;

  const ui = await mountBand($);
  expect((await ui.find({ type: "Text", text: /返事待ち/ }))?.text).toBe(
    "返事待ち 1 件・やること 1 件 ",
  );
  expect((await ui.find({ key: "toggle" }))?.props["label"]).toBe("一覧を表示");
  expect(await titles(ui)).toEqual([]);

  await ui.press({ key: "toggle" });
  expect((await ui.find({ key: "toggle" }))?.props["label"]).toBe(
    "一覧を閉じる",
  );
  expect(await titles(ui)).toEqual(["質問：Q", "やること：T"]);
  expect((await ui.find({ type: "Markdown" }))?.text).toBe("**本文**");
  expect(
    await ui.find({ type: "Text", text: /未回答の質問はありません/ }),
  ).toBeUndefined();
  const buttons = await ui.findAll({ type: "Button" });
  expect(buttons.slice(1).map((one) => [one.props["label"], one.text])).toEqual(
    [
      ["yes", "yes"],
      ["回答済み", "回答済み"],
      ["済んだ", "済んだ"],
    ],
  );

  await ui.press({ key: "toggle" });
  expect(await titles(ui)).toEqual([]);
  expect(pane).toEqual([]);
});

test("帯に広げた一覧から回答でき、残りの項目は開いたまま表示する", async ($, on) => {
  hookSession(on);
  fakeStore(on);
  const sent: string[] = [];
  on("prompt.submit", (_, e) => {
    sent.push(e.text);
    return { text: e.text };
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });
  const r = await add($, { title: "R" });

  const ui = await mountBand($);
  await ui.press({ key: "toggle" });
  await ui.press({ key: `choice-${q}-0` });
  expect(sent).toEqual(["「Q」への回答：yes"]);
  expect(await titles(ui)).toEqual(["質問：R"]);

  await ui.press({ key: `done-${r}` });
  // 一覧が空になったあとに足した項目は、閉じた帯から始まる。
  await add($, { title: "S" });
  expect((await ui.find({ key: "toggle" }))?.props["label"]).toBe("一覧を表示");
  expect(await titles(ui)).toEqual([]);
});

test("帯に広げた一覧にも、投稿に失敗したエラーを出して消せる", async ($, on) => {
  hookSession(on);
  fakeStore(on);
  on("prompt.submit", () => ({ drop: "stopped" }));
  on("ui.toast", () => ({ value: undefined }));
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await mountBand($);
  await ui.press({ key: "toggle" });
  await ui.press({ key: `choice-${q}-0` });
  expect(await titles(ui)).toEqual(["質問：Q"]);
  expect(await errorIn(ui)).toBe(
    "「Q」への回答を投稿できませんでした：stopped",
  );

  await ui.press({ key: "clear-error" });
  expect(await errorIn(ui)).toBeUndefined();
});

// $.store の代わりの Map。実際の $.store と同じく、値は JSON にして持つ。
function fakeStore(
  on: Parameters<TestBody>[1],
  faults: Faults = {},
): Map<string, string> {
  const saved = new Map<string, string>();
  on("store.get", (_, e) => {
    const json = saved.get(e.key);
    return { value: json === undefined ? undefined : JSON.parse(json) };
  });
  on("store.set", (_, e) => {
    if (faults.set) return { deny: "disk full" };
    saved.set(e.key, JSON.stringify(e.value));
    return { value: undefined };
  });
  on("store.delete", (_, e) => {
    if (faults.delete) return { deny: "disk full" };
    saved.delete(e.key);
    return { value: undefined };
  });
  return saved;
}

function savedTitles(saved: Map<string, string>): string[] | undefined {
  const json = saved.get("items:s1");
  if (json === undefined) return undefined;
  return (JSON.parse(json) as { title: string }[]).map((one) => one.title);
}

async function start($: Parameters<TestBody>[0]): Promise<void> {
  await $.session.start({ cwd: "/", surface: "desktop", isInteractive: true });
}

async function add(
  $: Parameters<TestBody>[0],
  input: { title: string; choices?: string[] },
): Promise<string> {
  const added = await $.tool.call({
    tool: TOOL,
    action: "add",
    ...input,
  } as never);
  const id = /id (\w+) で追加/.exec(
    String((added as { result?: unknown }).result),
  )?.[1];
  expect(id).toBeTruthy();
  return id ?? "";
}

async function titles(ui: {
  findAll: (query: {
    type: "Text";
    text: RegExp;
  }) => Promise<readonly { text: string }[]>;
}): Promise<string[]> {
  const found = await ui.findAll({ type: "Text", text: /^(質問|やること)：/ });
  return found.map((one) => one.text);
}

// ui.open と ui.close の呼び出しを順に記録する。
function hookSession(
  on: Parameters<TestBody>[1],
  faults: Faults = {},
): string[] {
  const pane: string[] = [];
  on("command.register", () => ({ value: { command: "questions" } }));
  on("tool.register", () => ({ value: { tool: "items" } }));
  on("ui.open", () => {
    pane.push("open");
    return { value: { isPlaced: true } };
  });
  on("ui.close", () => {
    if (faults.close) return { deny: "close failed" };
    pane.push("close");
    return { value: undefined };
  });
  on("session.start", (_, e) => ({ cwd: e.cwd }));
  on("session.id", () => {
    if (faults.sessionIdFails) return { deny: "no session" };
    return { value: faults.sessionId ?? "s1" };
  });
  return pane;
}

// 投稿を release するまで待たせる。
function holdSubmit(
  on: Parameters<TestBody>[1],
  result: (text: string) => { text: string } | { drop: string },
): { sent: string[]; release: () => void } {
  const sent: string[] = [];
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  on("prompt.submit", async (_, e) => {
    sent.push(e.text);
    await gate;
    return result(e.text);
  });
  return { sent, release: () => release() };
}

test("一覧を書き換えるたびに $.store に保存し、空になったら消す", async ($, on) => {
  hookSession(on);
  const saved = fakeStore(on);
  await start($);

  const a = await add($, { title: "A" });
  expect(savedTitles(saved)).toEqual(["A"]);
  const b = await add($, { title: "B" });
  expect(savedTitles(saved)).toEqual(["A", "B"]);
  await $.tool.call({ tool: TOOL, action: "resolve", id: a } as never);
  expect(savedTitles(saved)).toEqual(["B"]);
  await $.tool.call({ tool: TOOL, action: "resolve", id: b } as never);
  expect(saved.has("items:s1")).toBe(false);
});

test("$.store には項目の内容をそのまま保存する", async ($, on) => {
  hookSession(on);
  const saved = fakeStore(on);
  await start($);

  const added = async (input: object) =>
    /id (\w+) で追加/.exec(
      String(
        (
          (await $.tool.call({
            tool: TOOL,
            action: "add",
            ...input,
          } as never)) as { result?: unknown }
        ).result,
      ),
    )?.[1];
  const todo = await added({ kind: "todo", title: "T", body: "本文" });
  const asked = await added({ title: "Q", choices: ["a", "b"] });
  const plain = await added({ title: "P", choices: [] });
  const odd = await added({ kind: "memo", title: "K", body: "" });

  const createdAt = expect.any(String);
  expect(JSON.parse(saved.get("items:s1") ?? "null")).toEqual([
    { id: todo, kind: "todo", title: "T", body: "本文", createdAt },
    {
      id: asked,
      kind: "question",
      title: "Q",
      choices: ["a", "b"],
      createdAt,
    },
    { id: plain, kind: "question", title: "P", createdAt },
    { id: odd, kind: "question", title: "K", createdAt },
  ]);
});

test("並行して足しても、$.store に古い一覧が残らない", async ($, on) => {
  hookSession(on);
  const clock = mock.clock(on);
  const saved = new Map<string, string>();
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  let calls = 0;
  on("store.get", () => ({ value: undefined }));
  on("store.set", async (_, e) => {
    // 1 回目の保存だけ遅らせて、あとの保存が追い越せるようにする。
    if (calls++ === 0) await gate;
    saved.set(e.key, JSON.stringify(e.value));
    return { value: undefined };
  });
  await start($);

  const first = add($, { title: "A" });
  await clock.settle();
  const second = add($, { title: "B" });
  await clock.settle();
  release();
  await Promise.all([first, second]);

  expect(savedTitles(saved)).toEqual(["A", "B"]);
});

test("書き換えが例外で終わっても、次の書き換えは保存される", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on);
  await start($);

  faults.sessionIdFails = true;
  await expect(add($, { title: "A" })).rejects.toThrow();
  faults.sessionIdFails = false;
  await add($, { title: "B" });

  expect(savedTitles(saved)).toEqual(["B"]);
});

test("list は項目を 1 行ずつ返し、投稿を待つ質問は出さない", async ($, on) => {
  hookSession(on);
  fakeStore(on);
  const clock = mock.clock(on);
  const submit = holdSubmit(on, (text) => ({ text }));
  await start($);
  const a = await add($, { title: "A" });
  const q = await add($, { title: "Q", choices: ["yes"] });
  const listed = async (): Promise<unknown> =>
    (
      (await $.tool.call({ tool: TOOL, action: "list" } as never)) as {
        result?: unknown;
      }
    ).result;

  expect(await listed()).toBe(`- [${a}] (質問) A\n- [${q}] (質問) Q`);

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  expect(await listed()).toBe(`- [${a}] (質問) A`);
  submit.release();
  await pressed;
});

test("投稿を待つ間も質問は $.store に残り、投稿できたら消える", async ($, on) => {
  const pane = hookSession(on);
  const saved = fakeStore(on);
  const clock = mock.clock(on);
  const submit = holdSubmit(on, (text) => ({ text }));
  await start($);
  await add($, { title: "A" });
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();

  expect(submit.sent).toHaveLength(1);
  expect(await titles(ui)).toEqual(["質問：A"]);
  const band = await $.ui.mount({
    plugin: "session-questions",
    component: "AbovePrompt",
    surface: "desktop",
    props: { hasSurvey: false, isCollapsed: false, isWorking: false },
  } as never);
  expect((await band.find({ type: "Text", text: /返事待ち/ }))?.text).toBe(
    "返事待ち 1 件・やること 0 件 ",
  );
  await band.unmount();
  expect(savedTitles(saved)).toEqual(["A", "Q"]);
  const listed = await $.tool.call({ tool: TOOL, action: "list" } as never);
  expect((listed as { result?: unknown }).result).not.toContain("Q");

  // 待つ間にほかの項目が足されたり消されたりしても、質問は残る。
  await add($, { title: "B" });
  expect(savedTitles(saved)).toEqual(["A", "Q", "B"]);
  // $.store に sending が残ると、再起動後に質問が表示されない。
  expect(saved.get("items:s1")).not.toContain("sending");

  pane.length = 0;
  submit.release();
  await pressed;

  expect(savedTitles(saved)).toEqual(["A", "B"]);
  expect(await titles(ui)).toEqual(["質問：A", "質問：B"]);
  expect(pane).toEqual([]);
});

test("待つ間に項目が増減してから投稿に失敗すると、質問は元の並びに戻る", async ($, on) => {
  const pane = hookSession(on);
  const saved = fakeStore(on);
  const clock = mock.clock(on);
  const submit = holdSubmit(on, () => ({ drop: "stopped" }));
  on("ui.toast", () => ({ value: undefined }));
  await start($);
  const a = await add($, { title: "A" });
  const q = await add($, { title: "Q", choices: ["yes"] });

  pane.length = 0;
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  await $.tool.call({ tool: TOOL, action: "resolve", id: a } as never);
  await add($, { title: "B" });
  pane.length = 0;
  submit.release();
  await pressed;

  expect(await titles(ui)).toEqual(["質問：Q", "質問：B"]);
  expect(savedTitles(saved)).toEqual(["Q", "B"]);
  expect(pane).toEqual(["open"]);
});

test("待つ間に resolve した質問は、投稿に失敗しても戻らない", async ($, on) => {
  const pane = hookSession(on);
  const saved = fakeStore(on);
  const clock = mock.clock(on);
  const submit = holdSubmit(on, () => ({ drop: "stopped" }));
  on("ui.toast", () => ({ value: undefined }));
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  pane.length = 0;
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  // 表示する項目がなくなるので、待つ間はペインを閉じる。
  expect(pane).toEqual(["close"]);
  const listed = await $.tool.call({ tool: TOOL, action: "list" } as never);
  expect((listed as { result?: unknown }).result).toBe(
    "未回答の質問とやることはありません。",
  );
  const res = await $.tool.call({
    tool: TOOL,
    action: "resolve",
    id: q,
  } as never);
  expect((res as { deny?: string }).deny).toBeUndefined();
  expect(saved.has("items:s1")).toBe(false);
  submit.release();
  await pressed;

  expect(await titles(ui)).toEqual([]);
  expect(saved.has("items:s1")).toBe(false);
});

test("投稿を待つ間に再読み込みしても、質問は表示に戻らない", async ($, on) => {
  const pane = hookSession(on);
  const saved = fakeStore(on);
  const clock = mock.clock(on);
  const submit = holdSubmit(on, (text) => ({ text }));
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  pane.length = 0;
  await start($);

  // 表示する項目がなくても、開き直されたペインを再読み込みで閉じない。
  expect(pane).toEqual([]);
  expect(await titles(ui)).toEqual([]);
  expect(savedTitles(saved)).toEqual(["Q"]);
  submit.release();
  await pressed;
  expect(saved.has("items:s1")).toBe(false);
});

test("投稿待ちの質問が複数あっても、投稿が終わった質問だけを消すか戻す", async ($, on) => {
  hookSession(on);
  const saved = fakeStore(on);
  const clock = mock.clock(on);
  const finish = new Map<string, () => void>();
  on("prompt.submit", async (_, e) => {
    const title = /「(.+)」/.exec(e.text)?.[1] ?? "";
    await new Promise<void>((resolve) => finish.set(title, resolve));
    return title === "Q2" ? { drop: "stopped" } : { text: e.text };
  });
  on("ui.toast", () => ({ value: undefined }));
  await start($);
  const ids: string[] = [];
  for (const title of ["Q1", "Q2", "Q3"]) {
    ids.push(await add($, { title, choices: ["yes"] }));
  }

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed: Promise<unknown>[] = [];
  for (const id of ids) {
    pressed.push(ui.press({ key: `choice-${id}-0` }));
    await clock.settle();
  }
  finish.get("Q1")?.();
  await pressed[0];
  expect(savedTitles(saved)).toEqual(["Q2", "Q3"]);
  expect(await titles(ui)).toEqual([]);

  finish.get("Q2")?.();
  await pressed[1];
  expect(savedTitles(saved)).toEqual(["Q2", "Q3"]);
  expect(await titles(ui)).toEqual(["質問：Q2"]);

  finish.get("Q3")?.();
  await pressed[2];
  expect(savedTitles(saved)).toEqual(["Q2"]);
});

async function errorIn(ui: {
  find: (query: {
    type: "Text";
    text: RegExp;
  }) => Promise<{ text: string } | undefined>;
}): Promise<string | undefined> {
  return (await ui.find({ type: "Text", text: /ませんでした/ }))?.text;
}

test("投稿の前にペインを閉じられなければ、投稿せずに質問を戻す", async ($, on) => {
  const faults: Faults = {};
  const pane = hookSession(on, faults);
  fakeStore(on, faults);
  const sent: string[] = [];
  const toasts: string[] = [];
  on("prompt.submit", (_, e) => {
    sent.push(e.text);
    return { text: e.text };
  });
  on("ui.toast", (_, e) => {
    toasts.push(String((e as { text?: unknown }).text));
    return { value: undefined };
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  faults.close = true;
  pane.length = 0;
  await ui.press({ key: `choice-${q}-0` });

  expect(sent).toEqual([]);
  expect(await titles(ui)).toEqual(["質問：Q"]);
  expect(await errorIn(ui)).toMatch(/投稿できませんでした：.*close failed/);
  expect(toasts).toHaveLength(1);
  expect(pane).toEqual(["open"]);
});

test("保存できない状態で投稿に失敗しても、エラーを出して質問を表示する", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  fakeStore(on, faults);
  const toasts: string[] = [];
  on("prompt.submit", () => {
    faults.set = true;
    return { drop: "stopped" };
  });
  on("ui.toast", (_, e) => {
    toasts.push(String((e as { text?: unknown }).text));
    return { value: undefined };
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${q}-0` });

  const message = "「Q」への回答を投稿できませんでした：stopped";
  expect(await titles(ui)).toEqual(["質問：Q"]);
  expect(await errorIn(ui)).toBe(message);
  expect(toasts).toEqual([message]);
});

test("投稿できたあとの保存に失敗したら、エラーを出し、再読み込みでも質問を戻さない", async ($, on) => {
  const faults: Faults = {};
  const pane = hookSession(on, faults);
  const saved = fakeStore(on, faults);
  const sent: string[] = [];
  const toasts: string[] = [];
  on("prompt.submit", (_, e) => {
    sent.push(e.text);
    // 一覧が空になるので、投稿のあとの保存は store.delete になる。
    faults.delete = true;
    return { text: e.text };
  });
  on("ui.toast", (_, e) => {
    toasts.push(String((e as { text?: unknown }).text));
    return { value: undefined };
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  pane.length = 0;
  await ui.press({ key: `choice-${q}-0` });

  expect(await titles(ui)).toEqual([]);
  expect(await errorIn(ui)).toMatch(/投稿しましたが、一覧を保存できません/);
  expect(toasts).toHaveLength(1);
  expect(pane).toEqual(["close", "open"]);
  expect(savedTitles(saved)).toEqual(["Q"]);

  faults.delete = false;
  await start($);
  expect(await titles(ui)).toEqual([]);
  expect(saved.has("items:s1")).toBe(false);
  expect(sent).toHaveLength(1);
});

test("resolve の保存中に再読み込みしても、消した項目は戻らない", async ($, on) => {
  hookSession(on);
  const clock = mock.clock(on);
  const saved = new Map<string, string>();
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  on("store.get", (_, e) => {
    const json = saved.get(e.key);
    return { value: json === undefined ? undefined : JSON.parse(json) };
  });
  on("store.set", (_, e) => {
    saved.set(e.key, JSON.stringify(e.value));
    return { value: undefined };
  });
  on("store.delete", async (_, e) => {
    await gate;
    saved.delete(e.key);
    return { value: undefined };
  });
  await start($);
  const q = await add($, { title: "Q" });

  const resolved = $.tool.call({
    tool: TOOL,
    action: "resolve",
    id: q,
  } as never);
  await clock.settle();
  const reloaded = start($);
  await clock.settle();
  release();
  await Promise.all([resolved, reloaded]);

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual([]);
  expect(saved.has("items:s1")).toBe(false);
});

test("再読み込みは、項目があればペインを開き、なくても閉じない", async ($, on) => {
  const pane = hookSession(on);
  fakeStore(on);
  await start($);
  const a = await add($, { title: "A" });

  pane.length = 0;
  await start($);
  expect(pane).toEqual(["open"]);

  await $.tool.call({ tool: TOOL, action: "resolve", id: a } as never);
  pane.length = 0;
  await start($);
  expect(pane).toEqual([]);
});

test("session id が変わったあとの再読み込みは、その id の保存した一覧を使う", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on);
  const other = JSON.stringify([
    { id: "z", kind: "todo", title: "S2", createdAt: "2026-12-02" },
  ]);
  saved.set("items:s2", other);
  await start($);
  await add($, { title: "S1" });

  faults.sessionId = "s2";
  await start($);

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual(["やること：S2"]);
  expect(saved.get("items:s2")).toBe(other);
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

const FAILURES = [
  {
    name: "断られた",
    submit: () => ({ drop: "stopped" }),
    reason: "stopped",
  },
  {
    // prompt.submit に答えるフックがないと、$.prompt.submit は例外で終わる。
    name: "例外で終わった",
    submit: undefined,
    reason: "no implementation for prompt.submit",
  },
] as const;

for (const failure of FAILURES) {
  test(`投稿が${failure.name}ら、項目を戻してエラーをペインに残す`, async ($, on) => {
    const toasts: string[] = [];
    if (failure.submit) on("prompt.submit", failure.submit);
    on("ui.toast", (_, e) => {
      toasts.push(String((e as { text?: unknown }).text));
      return { value: undefined };
    });
    const id = await startWithChoices($, on);
    const message = `「retry の回数」への回答を投稿できませんでした：${failure.reason}`;

    let ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    await ui.press({ key: `choice-${id}-0` });
    await ui.unmount();
    expect(toasts).toEqual([message]);

    ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    expect((await ui.find({ type: "Text", text: /^質問：/ }))?.text).toBe(
      "質問：retry の回数",
    );
    expect(
      (await ui.find({ type: "Text", text: /投稿できません/ }))?.text,
    ).toBe(message);
    await ui.unmount();
  });
}

test("残したエラーは、次の回答が投稿されるか「エラーを消す」で消える", async ($, on) => {
  let fail = true;
  on("prompt.submit", (_, e) =>
    fail ? { drop: "stopped" } : { text: (e as { text: string }).text },
  );
  on("ui.toast", () => ({ value: undefined }));
  const id = await startWithChoices($, on);
  const errorText = async (): Promise<string | undefined> => {
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    const found = await ui.find({ type: "Text", text: /投稿できません/ });
    await ui.unmount();
    return found?.text;
  };
  const press = async (key: string): Promise<void> => {
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    await ui.press({ key });
    await ui.unmount();
  };

  await press(`choice-${id}-0`);
  expect(await errorText()).toBeTruthy();
  await press("clear-error");
  expect(await errorText()).toBeUndefined();

  await press(`choice-${id}-0`);
  expect(await errorText()).toBeTruthy();
  fail = false;
  await press(`choice-${id}-1`);
  expect(await errorText()).toBeUndefined();
});

test("title と body が文字列でなければ断り、項目を足さない", async ($, on) => {
  hookSession(on);
  const saved = fakeStore(on);
  await start($);
  const deny = async (input: object) =>
    (
      (await $.tool.call({ tool: TOOL, action: "add", ...input } as never)) as {
        deny?: string;
      }
    ).deny;

  for (const title of [undefined, "", 5]) {
    expect(await deny({ title })).toBe("add には文字列の title が要ります。");
  }
  expect(await deny({ title: "Q", body: 5 })).toBe(
    "body は文字列にしてください。",
  );
  expect(saved.size).toBe(0);
});

test("choices が空でない文字列の配列でなければ断る", async ($, on) => {
  await startWithChoices($, on);
  for (const choices of [["a", ""], ["a", " "], ["a", 1], "a"]) {
    const res = await $.tool.call({
      tool: TOOL,
      action: "add",
      title: "Q",
      choices,
    } as never);
    expect((res as { deny?: string }).deny).toBe(
      "choices は空でない文字列の配列にしてください。",
    );
  }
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
  await add($, { title: "ほかの質問" });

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
    await deny({ title: "Q", choices: ["1", "2", "3", "4", "5", "6"] }),
  ).toBeUndefined();
  expect(
    await deny({ title: "Q", choices: ["1", "2", "3", "4", "5", "6", "7"] }),
  ).toBe("choices は 6 件までです。");
  expect(await deny({ title: "T", kind: "todo", choices: ["a"] })).toBe(
    'choices は kind "question" の項目にだけ付けられます。',
  );
});

// 保存の失敗を知らせる文。
const UNSAVED =
  "一覧を保存できませんでした。次に保存できるまでにアプリを再起動すると、前に保存した一覧に戻ります：";

// toast の文を順に記録する。
function hookToast(on: Parameters<TestBody>[1]): string[] {
  const toasts: string[] = [];
  on("ui.toast", (_, e) => {
    toasts.push(String((e as { text?: unknown }).text));
    return { value: undefined };
  });
  return toasts;
}

async function call(
  $: Parameters<TestBody>[0],
  input: object,
): Promise<{ result?: unknown; deny?: string }> {
  return (await $.tool.call({ tool: TOOL, ...input } as never)) as {
    result?: unknown;
    deny?: string;
  };
}

// 項目が残る書き換えは store.set、最後の 1 件を消す書き換えは store.delete で保存する。
const SAVES = [
  { method: "set", others: ["B"] },
  { method: "delete", others: [] },
] as const;

test("add は store.set に失敗しても成功し、保存できなかったことを伝える", async ($, on) => {
  const faults: Faults = {};
  const pane = hookSession(on, faults);
  const saved = fakeStore(on, faults);
  const toasts = hookToast(on);
  await start($);

  faults.set = true;
  const added = await call($, { action: "add", title: "A" });

  const result = String(added.result);
  expect(added.deny).toBeUndefined();
  expect(result).toMatch(/^id \w+ で追加しました。\n- \[\w+\] \(質問\) A\n/);
  expect(result.split("\n")[2]).toMatch(new RegExp(`^${UNSAVED}.*disk full`));
  expect(toasts).toEqual([result.split("\n")[2]]);
  // 最後の open は、エラーを見せるために開いたもの。
  expect(pane).toEqual(["open", "open"]);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(await errorIn(ui)).toBe(toasts[0]);
  expect(saved.has("items:s1")).toBe(false);

  faults.set = false;
  const next = await call($, { action: "add", title: "B" });
  expect(String(next.result)).not.toContain("保存できません");
  expect(savedTitles(saved)).toEqual(["A", "B"]);
});

for (const { method, others } of SAVES) {
  test(`resolve は store.${method} に失敗しても成功し、保存できなかったことを伝える`, async ($, on) => {
    const faults: Faults = {};
    const pane = hookSession(on, faults);
    const saved = fakeStore(on, faults);
    const toasts = hookToast(on);
    await start($);
    const a = await add($, { title: "A" });
    for (const title of others) await add($, { title });

    faults[method] = true;
    pane.length = 0;
    const resolved = await call($, { action: "resolve", id: a });

    const lines = String(resolved.result).split("\n");
    expect(resolved.deny).toBeUndefined();
    expect(lines[0]).toBe(`id ${a} を消しました。`);
    expect(lines.at(-1)).toMatch(new RegExp(`^${UNSAVED}.*disk full`));
    expect(toasts).toEqual([lines.at(-1)]);
    // 一覧が空でいったん閉じたペインも、エラーを見せるために開く。
    expect(pane).toEqual([others.length === 0 ? "close" : "open", "open"]);
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    expect(await titles(ui)).toEqual(others.map((one) => `質問：${one}`));
    expect(await errorIn(ui)).toBe(toasts[0]);
    expect(savedTitles(saved)).toEqual(["A", ...others]);
  });
}

const DONE_BUTTONS = [
  { where: "ペイン", kind: "question", label: "回答済み" },
  { where: "ペイン", kind: "todo", label: "済んだ" },
  { where: "帯", kind: "question", label: "回答済み" },
  { where: "帯", kind: "todo", label: "済んだ" },
] as const;

for (const button of DONE_BUTTONS) {
  for (const { method, others } of SAVES) {
    test(`${button.where}の「${button.label}」ボタンは、store.${method} に失敗したらエラーを出す`, async ($, on) => {
      const faults: Faults = {};
      hookSession(on, faults);
      const saved = fakeStore(on, faults);
      const toasts = hookToast(on);
      await start($);
      const added = await call($, {
        action: "add",
        kind: button.kind,
        title: "A",
      });
      const a = /id (\w+) で追加/.exec(String(added.result))?.[1];
      for (const title of others) await add($, { title });

      let ui;
      if (button.where === "帯") {
        ui = await mountBand($);
        await ui.press({ key: "toggle" });
      } else {
        ui = await $.ui.mount({ ...PANE, surface: "desktop" });
      }
      expect((await ui.find({ key: `done-${a}` }))?.props["label"]).toBe(
        button.label,
      );
      faults[method] = true;
      await ui.press({ key: `done-${a}` });

      expect(toasts).toHaveLength(1);
      expect(toasts[0]).toMatch(new RegExp(`^${UNSAVED}.*disk full`));
      expect(await titles(ui)).toEqual(others.map((one) => `質問：${one}`));
      // 帯は一覧が空になると消えるので、エラーはペインでも確かめる。
      const pane =
        button.where === "帯"
          ? await $.ui.mount({ ...PANE, surface: "desktop" })
          : ui;
      expect(await errorIn(pane)).toBe(toasts[0]);
      expect(savedTitles(saved)).toEqual(["A", ...others]);
    });
  }
}

for (const where of ["ペイン", "帯"] as const) {
  for (const { method, others } of SAVES) {
    test(`${where}の回答の選択肢ボタンは、投稿のあとの store.${method} に失敗したらエラーを出す`, async ($, on) => {
      const faults: Faults = {};
      hookSession(on, faults);
      const saved = fakeStore(on, faults);
      const toasts = hookToast(on);
      const sent: string[] = [];
      on("prompt.submit", (_, e) => {
        sent.push(e.text);
        return { text: e.text };
      });
      await start($);
      const q = await add($, { title: "Q", choices: ["yes"] });
      for (const title of others) await add($, { title });

      let ui;
      if (where === "帯") {
        ui = await mountBand($);
        await ui.press({ key: "toggle" });
      } else {
        ui = await $.ui.mount({ ...PANE, surface: "desktop" });
      }
      faults[method] = true;
      await ui.press({ key: `choice-${q}-0` });

      expect(sent).toEqual(["「Q」への回答：yes"]);
      expect(toasts).toHaveLength(1);
      expect(toasts[0]).toMatch(
        new RegExp(`^「Q」への回答は投稿しましたが、${UNSAVED}.*disk full`),
      );
      expect(await titles(ui)).toEqual(others.map((one) => `質問：${one}`));
      const pane =
        where === "帯" ? await $.ui.mount({ ...PANE, surface: "desktop" }) : ui;
      expect(await errorIn(pane)).toBe(toasts[0]);
      expect(savedTitles(saved)).toEqual(["Q", ...others]);
    });
  }
}

test("再読み込みで store.set に失敗したら、項目を残してエラーを出す", async ($, on) => {
  const faults: Faults = {};
  const pane = hookSession(on, faults);
  fakeStore(on, faults);
  const toasts = hookToast(on);
  await start($);
  await add($, { title: "A" });

  faults.set = true;
  pane.length = 0;
  await start($);

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(new RegExp(`^${UNSAVED}.*disk full`));
  expect(pane).toEqual(["open", "open"]);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(await errorIn(ui)).toBe(toasts[0]);
});

test("再読み込みで store.delete に失敗したら、空の一覧にエラーを出す", async ($, on) => {
  const faults: Faults = {};
  const pane = hookSession(on, faults);
  fakeStore(on, faults);
  const toasts = hookToast(on);
  await start($);
  const a = await add($, { title: "A" });
  await call($, { action: "resolve", id: a });

  faults.delete = true;
  pane.length = 0;
  await start($);

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(new RegExp(`^${UNSAVED}.*disk full`));
  expect(pane).toEqual(["open"]);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await errorIn(ui)).toBe(toasts[0]);
});

test("保存した一覧を戻すときに store.set に失敗したら、戻した一覧にエラーを出す", async ($, on) => {
  const faults: Faults = { set: true };
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set(
    "items:s1",
    JSON.stringify([
      { id: "a1", kind: "todo", title: "T", createdAt: "2026-12-02" },
    ]),
  );
  const toasts = hookToast(on);
  await start($);

  expect(toasts).toHaveLength(1);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual(["やること：T"]);
  expect(await errorIn(ui)).toBe(toasts[0]);
});
