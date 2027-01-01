import { expect, mock, test } from "claude-code/testing";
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

// s2 に保存してある一覧。
const S2 = JSON.stringify([
  { id: "z", kind: "todo", title: "S2", createdAt: "2026-12-02" },
]);

// 前の id の保存から質問を消せなかったことを知らせる文。
const LEFT =
  "「Q」への回答は投稿しましたが、前のセッションの保存から項目を消せませんでした。前のセッションに戻ると、この項目がもう一度表示されることがあります：";

// s1 の質問 Q に回答し、投稿を待っている状態にする。finish を呼ぶと投稿が終わる。
async function pressAndWait(
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
  others: readonly string[],
  sent: { text: string } | { drop: string } = { text: "ok" },
) {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set("items:s2", S2);
  const toasts = hookToast(on);
  const clock = mock.clock(on);
  let release = (): void => {};
  const gate = new Promise<void>((resolve) => {
    release = resolve;
  });
  on("prompt.submit", async () => {
    await gate;
    return sent;
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });
  for (const title of others) await add($, { title });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  const finish = async (): Promise<void> => {
    release();
    await pressed;
  };
  return { faults, saved, toasts, clock, ui, q, finish };
}

// session id が変わったあと、投稿が終わるまでに session.start が来るかどうか。
const SWITCHES = [
  { name: "session id が変わったら", isStarted: true },
  {
    name: "session.start が来ないまま session id が変わったら",
    isStarted: false,
  },
] as const;

for (const { name, isStarted } of SWITCHES) {
  test(`投稿を待つ間に${name}、前の id の保存から答えた質問だけを消す`, async ($, on) => {
    const { faults, saved, toasts, ui, finish } = await pressAndWait($, on, [
      "A",
      "B",
    ]);
    const others = (
      JSON.parse(saved.get("items:s1") ?? "[]") as unknown[]
    ).slice(1);

    faults.sessionId = "s2";
    if (isStarted) await start($);
    await finish();

    expect(others).toHaveLength(2);
    expect(JSON.parse(saved.get("items:s1") ?? "null")).toEqual(others);
    expect(saved.get("items:s2")).toBe(S2);
    expect(await titles(ui)).toEqual(["やること：S2"]);
    expect(toasts).toEqual([]);

    faults.sessionId = "s1";
    await start($);
    expect(await titles(ui)).toEqual(["質問：A", "質問：B"]);
  });

  test(`投稿を待つ間に${name}、最後の 1 件だった前の id の保存はキーごと消す`, async ($, on) => {
    const { faults, saved, finish } = await pressAndWait($, on, []);

    faults.sessionId = "s2";
    if (isStarted) await start($);
    await finish();

    expect(saved.has("items:s1")).toBe(false);
    expect(saved.get("items:s2")).toBe(S2);
  });

  test(`投稿を待つ間に${name}、投稿に失敗した質問は前の id の保存に残す`, async ($, on) => {
    const { faults, saved, toasts, ui, finish } = await pressAndWait(
      $,
      on,
      ["A"],
      { drop: "stopped" },
    );

    faults.sessionId = "s2";
    if (isStarted) await start($);
    await finish();

    expect(toasts).toEqual(["「Q」への回答を投稿できませんでした：stopped"]);
    // 前のセッションの失敗を、新しいセッションの一覧の上に出さない。
    expect(await errorIn(ui)).toBe(
      isStarted ? undefined : "「Q」への回答を投稿できませんでした：stopped",
    );
    expect(savedTitles(saved)).toEqual(["Q", "A"]);
    expect(saved.get("items:s2")).toBe(S2);

    faults.sessionId = "s1";
    await start($);
    expect(await titles(ui)).toEqual(["質問：Q", "質問：A"]);
  });

  test(`投稿を待つ間に${name}元に戻っても、答えた質問は画面にも保存にも残らない`, async ($, on) => {
    const { faults, saved, toasts, ui, finish } = await pressAndWait($, on, [
      "A",
    ]);

    faults.sessionId = "s2";
    if (isStarted) await start($);
    faults.sessionId = "s1";
    if (isStarted) await start($);
    await finish();

    expect(await titles(ui)).toEqual(["質問：A"]);
    expect(savedTitles(saved)).toEqual(["A"]);
    expect(saved.get("items:s2")).toBe(S2);
    expect(toasts).toEqual([]);
  });
}

const FAILURES = [
  { method: "get", others: ["A"], reason: "read failed" },
  { method: "set", others: ["A"], reason: "disk full" },
  { method: "delete", others: [], reason: "disk full" },
] as const;

for (const { method, others, reason } of FAILURES) {
  test(`前の id の保存の store.${method} に失敗したら、投稿できたことと質問が残ったことをトーストで知らせる`, async ($, on) => {
    const { faults, saved, toasts, ui, finish } = await pressAndWait(
      $,
      on,
      others,
    );

    faults.sessionId = "s2";
    await start($);
    faults[method] = true;
    faults.key = "items:s1";
    await finish();

    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.startsWith(LEFT)).toBe(true);
    expect(toasts[0]).toContain(reason);
    expect(await errorIn(ui)).toBeUndefined();
    expect(savedTitles(saved)).toEqual(["Q", ...others]);
    expect(saved.get("items:s2")).toBe(S2);

    // 失敗したあとも、新しい id の一覧は書き換えられる。
    await add($, { title: "NEW" });
    expect(savedTitles(saved, "s2")).toEqual(["S2", "NEW"]);
  });
}

test("前の id と新しい id の両方の保存に失敗したら、両方を知らせる", async ($, on) => {
  const { faults, toasts, finish } = await pressAndWait($, on, ["A"]);

  faults.sessionId = "s2";
  await start($);
  faults.set = true;
  await finish();

  expect(toasts).toHaveLength(1);
  const lines = toasts[0]?.split("\n") ?? [];
  expect(lines).toHaveLength(2);
  expect(lines[0]?.startsWith(LEFT)).toBe(true);
  expect(lines[1]).toMatch(/^一覧を保存できませんでした。.*disk full/);
});

for (const others of [["A"], []]) {
  test(`待つ間に消した質問は、ほかの項目が ${others.length} 件なら前の id の保存を書き換えず、エラーも出さない`, async ($, on) => {
    const { faults, saved, toasts, q, finish } = await pressAndWait(
      $,
      on,
      others,
    );
    await call($, { action: "resolve", id: q });
    const before = saved.get("items:s1");

    faults.sessionId = "s2";
    await start($);
    faults.set = true;
    faults.delete = true;
    faults.key = "items:s1";
    await finish();

    expect(toasts).toEqual([]);
    expect(saved.get("items:s1")).toBe(before);
  });
}

test("前の id の保存から消す間にその id に戻って足した項目は、上書きされずに残る", async ($, on) => {
  const { faults, saved, clock, ui, finish } = await pressAndWait($, on, ["A"]);
  faults.sessionId = "s2";
  await start($);

  let release = (): void => {};
  faults.getGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const finished = finish();
  await clock.settle();
  // 消すための読み込みだけを遅らせて、あとの書き換えが追い越せるようにする。
  delete faults.getGate;
  faults.sessionId = "s1";
  const added = add($, { title: "NEW" });
  await clock.settle();
  release();
  await Promise.all([finished, added]);

  expect(savedTitles(saved)).toEqual(["A", "NEW"]);
  expect(await titles(ui)).toEqual(["質問：A", "質問：NEW"]);
});

test("session id が変わる前に始まった保存が遅れても、答えた質問は前の id の保存に戻らない", async ($, on) => {
  const { faults, saved, clock, finish } = await pressAndWait($, on, ["A"]);

  let release = (): void => {};
  faults.setGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const added = add($, { title: "B" });
  await clock.settle();
  // 足した項目の保存だけを遅らせて、質問を消す書き換えが追い越せるようにする。
  delete faults.setGate;
  faults.sessionId = "s2";
  const finished = finish();
  await clock.settle();
  release();
  await Promise.all([added, finished]);

  expect(savedTitles(saved)).toEqual(["A", "B"]);
  expect(saved.get("items:s2")).toBe(S2);
});

test("session id が変わり、投稿のあとで id を読めなければ、質問がもう一度表示されることがあると知らせる", async ($, on) => {
  const { faults, saved, toasts, ui, finish } = await pressAndWait($, on, [
    "A",
  ]);

  faults.sessionId = "s2";
  await start($);
  faults.sessionIdFails = true;
  await finish();

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(
    /^「Q」への回答は投稿しましたが、一覧を更新できませんでした。この質問がもう一度表示されることがあります：.*no session/,
  );
  expect(await errorIn(ui)).toBeUndefined();
  expect(savedTitles(saved)).toEqual(["Q", "A"]);
});
