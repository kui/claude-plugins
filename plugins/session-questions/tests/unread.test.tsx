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

// 質問 1 件の一覧を、$.store に保存する形にする。
function savedList(id: string, title: string): string {
  return JSON.stringify([
    { id, kind: "question", title, createdAt: "2026-12-02" },
  ]);
}

// 項目 OLD を保存してある $.store の読み込みに失敗した状態で、セッションを始める。
async function startUnread(
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
) {
  const faults: Faults = { get: true };
  const pane = hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set("items:s1", savedList("old", "OLD"));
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

test("読み込んだ一覧を足したあとに止まっても、読み直しで項目を二重にしない", async ($, on) => {
  hookSession(on);
  const saved = fakeStore(on);
  hookToast(on);
  const old = ["OLD1", "OLD2"].map((title) => ({
    id: title,
    kind: "question",
    title,
    createdAt: "2026-12-02",
  }));
  saved.set("items:s1", JSON.stringify(old));
  let isStopped = false;
  on("state.set", (_, e, next) => {
    const { key, value } = e as unknown as { key: string; value: unknown };
    if (!isStopped && key === "unread" && value === false) {
      isStopped = true;
      return { deny: "stop" } as never;
    }
    return next(e);
  });
  await start($);
  await add($, { title: "NEW" });

  expect(isStopped).toBe(true);
  expect(savedTitles(saved)).toEqual(["OLD1", "OLD2", "NEW"]);
});

// 一覧を見る 3 つの操作。resolve は一覧にない id を渡す。
const LOOKS = {
  list: async ($: Parameters<TestBody>[0]) =>
    String((await call($, { action: "list" })).result),
  "/questions": async ($: Parameters<TestBody>[0]) =>
    String(
      (
        (await $.command.run({ command: "questions", args: "" } as never)) as {
          text?: string;
        }
      ).text,
    ),
  "一覧にない id の resolve": async ($: Parameters<TestBody>[0]) =>
    String((await call($, { action: "resolve", id: "nope" })).deny),
};

for (const [name, look] of Object.entries(LOOKS)) {
  test(`${name}は、読み直したあとの保存に失敗したらエラーを出す`, async ($, on) => {
    const { faults, toasts } = await startUnread($, on);
    await add($, { title: "A" });

    toasts.length = 0;
    faults.get = false;
    faults.set = true;
    const text = await look($);

    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatch(/^一覧を保存できませんでした。.*disk full/);
    expect(text.split("\n").at(-1)).toBe(toasts[0]);
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    expect(await errorIn(ui)).toBe(toasts[0]);
  });

  test(`${name}は、session.start が来ないまま session id が変わったら、新しい id の一覧を使う`, async ($, on) => {
    const faults: Faults = {};
    hookSession(on, faults);
    const saved = fakeStore(on, faults);
    saved.set("items:s2", savedList("z", "S2"));
    await start($);
    await add($, { title: "S1" });

    faults.sessionId = "s2";
    const text = await look($);

    expect(text.split("\n").at(-1)).toBe("- [z] (質問) S2");
    expect(savedTitles(saved)).toEqual(["S1"]);
  });
}

test("session.start が来ないまま session id が変わったら、前の id の項目の resolve を断る", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  await start($);
  const a = await add($, { title: "S1" });

  faults.sessionId = "s2";
  const resolved = await call($, { action: "resolve", id: a });

  expect(resolved.deny?.split("\n")[0]).toBe(`id ${a} の項目はありません。`);
  expect(savedTitles(saved)).toEqual(["S1"]);
});

test("読み込めたら、読み込みの失敗のエラーを消す", async ($, on) => {
  const { faults } = await startUnread($, on);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await errorIn(ui)).toMatch(UNREAD);

  faults.get = false;
  await call($, { action: "list" });
  expect(await errorIn(ui)).toBeUndefined();
});

test("読み込めたら、回答を投稿したあとに出た読み込みの失敗のエラーも消す", async ($, on) => {
  on("prompt.submit", (_, e) => ({ text: e.text }));
  const { faults } = await startUnread($, on);
  const q = await add($, { title: "Q", choices: ["yes"] });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${q}-0` });
  expect(await errorIn(ui)).toMatch(
    /^「Q」への回答は投稿しましたが、保存してある一覧を読み込めません/,
  );

  faults.get = false;
  await call($, { action: "list" });
  expect(await errorIn(ui)).toBeUndefined();
});

test("読み込めても、回答の投稿に失敗したエラーは消さない", async ($, on) => {
  on("prompt.submit", () => ({ drop: "stopped" }));
  const { faults } = await startUnread($, on);
  const q = await add($, { title: "Q", choices: ["yes"] });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${q}-0` });

  faults.get = false;
  await call($, { action: "list" });
  expect(await titles(ui)).toEqual(["質問：OLD", "質問：Q"]);
  expect(await errorIn(ui)).toBe(
    "「Q」への回答を投稿できませんでした：stopped",
  );
});

// 投稿を待つ間に s2 に変わる状態で、s1 の質問に回答する。
async function answerAcrossSessions(
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
  submit: (faults: Faults) => Promise<{ text: string } | { drop: string }>,
) {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set("items:s2", savedList("z", "S2"));
  const toasts = hookToast(on);
  on("prompt.submit", () => {
    faults.sessionId = "s2";
    return submit(faults);
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${q}-0` });
  expect(await titles(ui)).toEqual(["質問：S2"]);
  return { toasts, error: await errorIn(ui) };
}

test("投稿を待つ間にセッションが変わったら、投稿の失敗はトーストだけで知らせる", async ($, on) => {
  const { toasts, error } = await answerAcrossSessions($, on, async () => {
    await start($);
    return { drop: "stopped" };
  });

  expect(toasts).toEqual(["「Q」への回答を投稿できませんでした：stopped"]);
  expect(error).toBeUndefined();
});

test("投稿を待つ間にセッションが変わったら、投稿のあとの保存の失敗はトーストだけで知らせる", async ($, on) => {
  const { toasts, error } = await answerAcrossSessions(
    $,
    on,
    async (faults) => {
      await start($);
      faults.set = true;
      return { text: "ok" };
    },
  );

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(/^「Q」への回答は投稿しましたが、一覧を保存/);
  expect(error).toBeUndefined();
});

test("投稿を待つ間にセッションが変わったら、投稿できても新しいセッションのエラーを消さない", async ($, on) => {
  const { toasts, error } = await answerAcrossSessions(
    $,
    on,
    async (faults) => {
      faults.set = true;
      await start($);
      faults.set = false;
      return { text: "ok" };
    },
  );

  expect(toasts).toHaveLength(1);
  expect(error).toMatch(/^一覧を保存できませんでした/);
  expect(error).toBe(toasts[0]);
});
