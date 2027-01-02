import { expect, test } from "claude-code/testing";
import type { TestBody } from "claude-code/testing";

import {
  PANE,
  add,
  call,
  fakeStore,
  hookSession,
  hookToast,
  savedTitles,
  start,
  titles,
} from "./helpers";
import type { Faults } from "./helpers";

// 足した項目を保存できないまま、別の id へ移って元の id に戻る場合のテスト。

// A を保存してある s1 でセッションを始める。
async function setUp($: Parameters<TestBody>[0], on: Parameters<TestBody>[1]) {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set(
    "items:s1",
    JSON.stringify([
      { id: "a", kind: "question", title: "A", createdAt: "2026-12-02" },
    ]),
  );
  const toasts = hookToast(on);
  const go = async (sessionId: string): Promise<void> => {
    faults.sessionId = sessionId;
    await start($);
  };
  return { faults, saved, toasts, go };
}

test("保存に失敗したまま別の id へ移って戻っても、足した項目を表示して保存し直す", async ($, on) => {
  const { faults, saved, toasts, go } = await setUp($, on);
  await start($);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });

  faults.set = true;
  await add($, { title: "B" });
  await add($, { title: "C" });
  delete faults.set;
  toasts.length = 0;
  await go("s2");
  expect(await titles(ui)).toEqual([]);
  expect(saved.has("items:s2")).toBe(false);
  await go("s1");

  expect(await titles(ui)).toEqual(["質問：A", "質問：B", "質問：C"]);
  expect(savedTitles(saved)).toEqual(["A", "B", "C"]);
  expect(toasts).toEqual([]);
});

test("読み込めていない間に足した項目は、別の id へ移って戻ると表示し、読み込めたら保存した一覧と合わせる", async ($, on) => {
  const { faults, saved, go } = await setUp($, on);
  faults.get = true;
  faults.key = "items:s1";
  await start($);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await add($, { title: "B" });
  await go("s2");
  expect(await titles(ui)).toEqual([]);

  await go("s1");
  expect(await titles(ui)).toEqual(["質問：B"]);
  expect(savedTitles(saved)).toEqual(["A"]);

  delete faults.get;
  await call($, { action: "list" });
  expect(await titles(ui)).toEqual(["質問：A", "質問：B"]);
  expect(savedTitles(saved)).toEqual(["A", "B"]);
});

test("両方の id で保存に失敗しても、足した項目はそれぞれの id に戻る", async ($, on) => {
  const { faults, saved, go } = await setUp($, on);
  await start($);
  faults.set = true;
  await add($, { title: "B" });
  await go("s2");
  await add($, { title: "S2" });
  delete faults.set;

  await go("s1");
  expect(savedTitles(saved)).toEqual(["A", "B"]);
  expect(saved.has("items:s2")).toBe(false);
  await go("s2");
  expect(savedTitles(saved, "s2")).toEqual(["S2"]);
});

test("失敗を返した保存が実際には書かれていても、戻ったときに項目を二重にしない", async ($, on) => {
  const { faults, saved, go } = await setUp($, on);
  await start($);
  faults.set = true;
  const b = await add($, { title: "B" });
  saved.set(
    "items:s1",
    JSON.stringify([
      ...(JSON.parse(saved.get("items:s1") ?? "[]") as unknown[]),
      { id: b, kind: "question", title: "B", createdAt: "2026-12-02" },
    ]),
  );
  delete faults.set;
  await go("s2");
  await go("s1");

  expect(savedTitles(saved)).toEqual(["A", "B"]);
});

test("保存できていない項目を resolve したら、別の id へ移って戻っても復活しない", async ($, on) => {
  const { faults, saved, go } = await setUp($, on);
  await start($);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  faults.set = true;
  const b = await add($, { title: "B" });
  await call($, { action: "resolve", id: b });
  delete faults.set;

  // 1 度目に戻ったときに消した記録を忘れるので、2 度目も確かめる。
  for (const sessionId of ["s2", "s1", "s2", "s1"]) await go(sessionId);
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(savedTitles(saved)).toEqual(["A"]);
});

test("session.start が来ないまま id が変わったあと、保存できていない前の id の項目を消したら、戻っても復活しない", async ($, on) => {
  const { faults, saved, go } = await setUp($, on);
  await start($);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  faults.set = true;
  const b = await add($, { title: "B" });
  await add($, { title: "C" });
  delete faults.set;

  faults.sessionId = "s2";
  await ui.press({ key: `done-${b}` });
  await go("s1");

  expect(await titles(ui)).toEqual(["質問：A", "質問：C"]);
  expect(savedTitles(saved)).toEqual(["A", "C"]);
});

test("保存し直せた項目は $.state の記録に残さず、ほかの id の保存できていない項目の記録は残す", async ($, on) => {
  let last: unknown;
  on("state.set", (_, e, next) => {
    const { key, value } = e as { key: string; value: unknown };
    if (key === "added") last = value;
    return next(e);
  });
  const { faults, go } = await setUp($, on);
  await start($);
  faults.set = true;
  await add($, { title: "B" });
  delete faults.set;
  await go("s2");
  await add($, { title: "S2" });
  expect(last).toMatchObject([{ sessionId: "s1", item: { title: "B" } }]);

  await go("s1");
  expect(last).toEqual([]);
});

test("保存できていない前の id の項目を消す途中で added を書けずに止まっても、戻ったときに復活しない", async ($, on) => {
  let isArmed = false;
  on("state.set", (_, e, next) => {
    if (isArmed && (e as { key: string }).key === "added") {
      isArmed = false;
      return { deny: "stopped" };
    }
    return next(e);
  });
  const { faults, saved, go } = await setUp($, on);
  await start($);
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  faults.set = true;
  const b = await add($, { title: "B" });
  delete faults.set;

  faults.sessionId = "s2";
  isArmed = true;
  await ui.press({ key: `done-${b}` }).catch(() => undefined);
  expect(isArmed).toBe(false);
  await go("s1");

  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(savedTitles(saved)).toEqual(["A"]);
});

test("一覧の切り替えに失敗して追加できなかった項目は、あとから現れない", async ($, on) => {
  let isArmed = false;
  on("state.set", (_, e, next) => {
    if (isArmed && (e as { key: string }).key === "owner") {
      isArmed = false;
      return { deny: "stopped" };
    }
    return next(e);
  });
  const { faults, saved } = await setUp($, on);
  await start($);

  faults.sessionId = "s2";
  isArmed = true;
  const failed = await call($, { action: "add", title: "B" }).catch(
    () => undefined,
  );
  expect(isArmed).toBe(false);
  expect(failed?.result).toBeUndefined();

  await add($, { title: "C" });
  expect(savedTitles(saved, "s2")).toEqual(["C"]);
  expect(savedTitles(saved)).toEqual(["A"]);
});
