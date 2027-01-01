import { expect, test } from "claude-code/testing";
import type { TestBody } from "claude-code/testing";

import {
  PANE,
  add,
  call,
  errorIn,
  fakeStore,
  hookSession,
  hookToast,
  savedTitles,
  start,
  titles,
} from "./helpers";
import type { Faults } from "./helpers";

// 読み込みの失敗を知らせる文。
const UNREAD = /^保存してある一覧を読み込めませんでした。.*read failed/;

// 項目 OLD を保存してある $.store の読み込みに失敗した状態で、セッションを始める。
async function startUnread(
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
) {
  const faults: Faults = { get: true };
  const pane = hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set(
    "items:s1",
    JSON.stringify([
      { id: "old", kind: "question", title: "OLD", createdAt: "2026-12-02" },
    ]),
  );
  const toasts = hookToast(on);
  await start($);
  return { faults, pane, saved, toasts };
}

test("保存した一覧を読み込めなければエラーを出し、次の add で読み直して足し合わせる", async ($, on) => {
  const { faults, pane, saved, toasts } = await startUnread($, on);

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(UNREAD);
  expect(pane.at(-1)).toBe("open");
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await errorIn(ui)).toBe(toasts[0]);

  faults.get = false;
  const added = await call($, { action: "add", title: "NEW" });

  expect(String(added.result)).toMatch(
    /^id \w+ で追加しました。\n- \[old\] \(質問\) OLD\n- \[\w+\] \(質問\) NEW$/,
  );
  expect(await titles(ui)).toEqual(["質問：OLD", "質問：NEW"]);
  expect(savedTitles(saved)).toEqual(["OLD", "NEW"]);

  // 一度読み込めたら、次の書き換えで同じ項目を足し直さない。
  await add($, { title: "NEXT" });
  expect(savedTitles(saved)).toEqual(["OLD", "NEW", "NEXT"]);
});

test("読み直しにも失敗する間は、追加も空にする削除も保存せず、保存済みの一覧を残す", async ($, on) => {
  const { faults, saved, toasts } = await startUnread($, on);

  const added = await call($, { action: "add", title: "A" });
  const lines = String(added.result).split("\n");
  expect(lines[1]).toMatch(/^- \[\w+\] \(質問\) A$/);
  expect(lines[2]).toMatch(UNREAD);
  expect(toasts.at(-1)).toBe(lines[2]);
  expect(savedTitles(saved)).toEqual(["OLD"]);

  const a = /id (\w+) で追加/.exec(lines[0] ?? "")?.[1];
  const resolved = await call($, { action: "resolve", id: a });
  expect(String(resolved.result).split("\n")[0]).toBe(`id ${a} を消しました。`);
  expect(String(resolved.result).split("\n").at(-1)).toMatch(UNREAD);
  expect(savedTitles(saved)).toEqual(["OLD"]);

  // 読み込めていない間に消した項目は、読み込めたあとも戻らない。
  await add($, { title: "B" });
  faults.get = false;
  await add($, { title: "C" });
  expect(savedTitles(saved)).toEqual(["OLD", "B", "C"]);
});

test("読み込めていない間に再読み込みしても、保存済みの一覧を残して読み直す", async ($, on) => {
  const { faults, saved, toasts } = await startUnread($, on);
  await add($, { title: "A" });

  toasts.length = 0;
  await start($);
  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(UNREAD);
  expect(savedTitles(saved)).toEqual(["OLD"]);

  faults.get = false;
  await start($);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual(["質問：OLD", "質問：A"]);
  expect(savedTitles(saved)).toEqual(["OLD", "A"]);
});

test("保存済みの項目の resolve は、読み込めなければ理由を付けて断り、読み直せたら消す", async ($, on) => {
  const { faults, saved } = await startUnread($, on);

  const denied = await call($, { action: "resolve", id: "old" });
  expect(denied.deny?.split("\n")[0]).toBe("id old の項目はありません。");
  expect(denied.deny?.split("\n").at(-1)).toMatch(UNREAD);
  expect(savedTitles(saved)).toEqual(["OLD"]);

  faults.get = false;
  const resolved = await call($, { action: "resolve", id: "old" });
  expect(resolved.deny).toBeUndefined();
  expect(saved.has("items:s1")).toBe(false);
});

test("list は読み込めていない一覧を読み直し、読み込めなければそう伝える", async ($, on) => {
  const { faults, pane } = await startUnread($, on);

  const failed = await call($, { action: "list" });
  expect(String(failed.result).split("\n").at(-1)).toMatch(UNREAD);

  faults.get = false;
  pane.length = 0;
  const listed = await call($, { action: "list" });
  expect(listed.result).toBe("- [old] (質問) OLD");
  expect(pane).toEqual(["open"]);

  // 読み込めたあとの list は、ユーザーが閉じたペインを開き直さない。
  await call($, { action: "list" });
  expect(pane).toEqual(["open"]);
});

test("/questions は読み込めていない一覧を読み直し、読み込めなければそう伝える", async ($, on) => {
  const { faults } = await startUnread($, on);
  const questions = async () =>
    (
      (await $.command.run({ command: "questions", args: "" } as never)) as {
        text?: string;
      }
    ).text;

  expect((await questions())?.split("\n").at(-1)).toMatch(UNREAD);
  faults.get = false;
  expect(await questions()).toBe("- [old] (質問) OLD");
});

test("session id が変わったら、前のセッションの項目とエラーを残さない", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  hookToast(on);
  on("prompt.submit", () => ({ drop: "stopped" }));
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${q}-0` });
  expect(await errorIn(ui)).toMatch(/投稿できませんでした/);

  // 同じセッションの再読み込みでは、エラーを消さない。
  await start($);
  expect(await errorIn(ui)).toMatch(/投稿できませんでした/);

  faults.sessionId = "s2";
  await start($);
  expect(await errorIn(ui)).toBeUndefined();
  expect(await titles(ui)).toEqual([]);
  expect(savedTitles(saved)).toEqual(["Q"]);
  expect(saved.has("items:s2")).toBe(false);
});

test("session id が変わったあとの読み込みに失敗しても、どちらのセッションの保存も変えない", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  const toasts = hookToast(on);
  await start($);
  await add($, { title: "S1" });
  const other = JSON.stringify([
    { id: "z", kind: "todo", title: "S2", createdAt: "2026-12-02" },
  ]);
  saved.set("items:s2", other);

  faults.sessionId = "s2";
  faults.get = true;
  await start($);

  expect(toasts.at(-1)).toMatch(UNREAD);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual([]);
  expect(savedTitles(saved)).toEqual(["S1"]);
  expect(saved.get("items:s2")).toBe(other);
});

test("保存した一覧がないセッションの開始は、store.delete に失敗する状態でもエラーを出さない", async ($, on) => {
  const faults: Faults = { delete: true };
  const pane = hookSession(on, faults);
  fakeStore(on, faults);
  const toasts = hookToast(on);
  await start($);

  expect(toasts).toEqual([]);
  expect(pane).toEqual([]);
});
