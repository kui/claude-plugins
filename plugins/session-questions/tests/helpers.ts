import { expect } from "claude-code/testing";
import type { TestBody } from "claude-code/testing";

export const PANE = {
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

export const TOOL = "mcp__session-questions__items";

// テストで起こす失敗と、途中で変える session id。
export type Faults = {
  get?: boolean;
  set?: boolean;
  delete?: boolean;
  // 読み書きの失敗を、このキーだけで起こす。
  key?: string;
  // 読み込んだ値を返すのを、これが終わるまで遅らせる。
  getGate?: Promise<void>;
  // 書き込みを、これが終わるまで遅らせる。
  setGate?: Promise<void>;
  close?: boolean;
  sessionId?: string;
  sessionIdFails?: boolean;
};

export function mountBand($: Parameters<TestBody>[0]) {
  return $.ui.mount({
    plugin: "session-questions",
    component: "AbovePrompt",
    surface: "desktop",
    props: { hasSurvey: false, isCollapsed: false, isWorking: false },
  } as never);
}

// $.store の代わりの Map。実際の $.store と同じく、値は JSON にして持つ。
export function fakeStore(
  on: Parameters<TestBody>[1],
  faults: Faults = {},
): Map<string, string> {
  const saved = new Map<string, string>();
  const fails = (method: "get" | "set" | "delete", key: string): boolean =>
    faults[method] === true && (faults.key ?? key) === key;
  on("store.get", async (_, e) => {
    if (fails("get", e.key)) return { deny: "read failed" };
    const json = saved.get(e.key);
    await faults.getGate;
    return { value: json === undefined ? undefined : JSON.parse(json) };
  });
  on("store.set", async (_, e) => {
    if (fails("set", e.key)) return { deny: "disk full" };
    await faults.setGate;
    saved.set(e.key, JSON.stringify(e.value));
    return { value: undefined };
  });
  on("store.delete", (_, e) => {
    if (fails("delete", e.key)) return { deny: "disk full" };
    saved.delete(e.key);
    return { value: undefined };
  });
  return saved;
}

export function savedTitles(
  saved: Map<string, string>,
  sessionId = "s1",
): string[] | undefined {
  const json = saved.get(`items:${sessionId}`);
  if (json === undefined) return undefined;
  return (JSON.parse(json) as { title: string }[]).map((one) => one.title);
}

export async function start($: Parameters<TestBody>[0]): Promise<void> {
  await $.session.start({ cwd: "/", surface: "desktop", isInteractive: true });
}

export async function add(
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

export async function titles(ui: {
  findAll: (query: {
    type: "Text";
    text: RegExp;
  }) => Promise<readonly { text: string }[]>;
}): Promise<string[]> {
  const found = await ui.findAll({ type: "Text", text: /^(質問|やること)：/ });
  return found.map((one) => one.text);
}

// ui.open と ui.close の呼び出しを順に記録する。
export function hookSession(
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

export async function errorIn(ui: {
  find: (query: {
    type: "Text";
    text: RegExp;
  }) => Promise<{ text: string } | undefined>;
}): Promise<string | undefined> {
  return (await ui.find({ type: "Text", text: /ませんでした/ }))?.text;
}

// toast の文を順に記録する。
export function hookToast(on: Parameters<TestBody>[1]): string[] {
  const toasts: string[] = [];
  on("ui.toast", (_, e) => {
    toasts.push(String((e as { text?: unknown }).text));
    return { value: undefined };
  });
  return toasts;
}

export async function call(
  $: Parameters<TestBody>[0],
  input: object,
): Promise<{ result?: unknown; deny?: string }> {
  return (await $.tool.call({ tool: TOOL, ...input } as never)) as {
    result?: unknown;
    deny?: string;
  };
}
