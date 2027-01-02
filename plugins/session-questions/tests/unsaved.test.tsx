import { expect, test } from "claude-code/testing";

import {
  PANE,
  add,
  call,
  errorIn,
  fakeStore,
  hookSession,
  hookToast,
  mountBand,
  savedTitles,
  start,
  titles,
} from "./helpers";
import type { Faults } from "./helpers";

// 保存の失敗を知らせる文。
const UNSAVED =
  "一覧を保存できませんでした。次に保存できるまでにアプリを再起動すると、保存できていない追加や削除は取り消されます：";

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
  expect(pane.at(-1)).toBe("open");
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(await errorIn(ui)).toBe(toasts[0]);
  expect(saved.has("items:s1")).toBe(false);

  faults.set = false;
  const next = await call($, { action: "add", title: "B" });
  // 保存できたときの結果には、知らせる文も空の行も付かない。
  expect(String(next.result)).toMatch(
    /^id \w+ で追加しました。\n- \[\w+\] \(質問\) A\n- \[\w+\] \(質問\) B$/,
  );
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
    expect(pane.at(-1)).toBe("open");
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
  expect(pane.at(-1)).toBe("open");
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
  faults.delete = true;
  await call($, { action: "resolve", id: a });

  toasts.length = 0;
  pane.length = 0;
  await start($);

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(new RegExp(`^${UNSAVED}.*disk full`));
  expect(pane.at(-1)).toBe("open");
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  expect(await errorIn(ui)).toBe(toasts[0]);
});

for (const { name, isDeleted } of [
  { name: "保存した一覧がないと読み込みで分かった", isDeleted: false },
  { name: "保存した一覧を消した", isDeleted: true },
]) {
  test(`${name}あとの再読み込みは、store.delete に失敗する状態でもエラーを出さない`, async ($, on) => {
    const faults: Faults = {};
    const pane = hookSession(on, faults);
    fakeStore(on, faults);
    const toasts = hookToast(on);
    await start($);
    if (isDeleted) {
      const a = await add($, { title: "A" });
      await call($, { action: "resolve", id: a });
    }

    faults.delete = true;
    pane.length = 0;
    await start($);

    expect(toasts).toEqual([]);
    expect(pane).toEqual([]);
  });
}

test("失敗を返した store.set が実際には書いた一覧も、空になったら消す", async ($, on) => {
  const faults: Faults = { set: true };
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  hookToast(on);
  await start($);
  const a = await add($, { title: "A" });
  saved.set(
    "items:s1",
    JSON.stringify([
      { id: a, kind: "question", title: "A", createdAt: "2026-12-02" },
    ]),
  );

  await call($, { action: "resolve", id: a });

  expect(saved.has("items:s1")).toBe(false);
});

for (const isStopped of [false, true]) {
  test(`消せなかった一覧は、保存のない別の id へ移って戻ったときに消す${isStopped ? "（戻る途中で absent を書けずに止まった場合）" : ""}`, async ($, on) => {
    let isArmed = false;
    on("state.set", (_, e, next) => {
      if (isArmed && (e as { key: string }).key === "absent") {
        isArmed = false;
        return { deny: "stopped" };
      }
      return next(e);
    });
    const faults: Faults = {};
    hookSession(on, faults);
    const saved = fakeStore(on, faults);
    hookToast(on);
    await start($);
    const a = await add($, { title: "A" });
    faults.delete = true;
    await call($, { action: "resolve", id: a });
    faults.sessionId = "s2";
    await start($);
    expect(savedTitles(saved)).toEqual(["A"]);

    delete faults.delete;
    faults.sessionId = "s1";
    if (isStopped) {
      isArmed = true;
      await start($).catch(() => undefined);
      expect(isArmed).toBe(false);
    }
    await start($);

    expect(saved.has("items:s1")).toBe(false);
  });
}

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

test("投稿のあとの書き換えが例外で終わったら、エラーを出す", async ($, on) => {
  const faults: Faults = {};
  hookSession(on, faults);
  fakeStore(on);
  const toasts = hookToast(on);
  on("prompt.submit", (_, e) => {
    faults.sessionIdFails = true;
    return { text: e.text };
  });
  await start($);
  const q = await add($, { title: "Q", choices: ["yes"] });

  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  await ui.press({ key: `choice-${q}-0` });

  expect(toasts).toHaveLength(1);
  expect(toasts[0]).toMatch(
    /^「Q」への回答は投稿しましたが、一覧を更新できませんでした。この質問がもう一度表示されることがあります：.*no session/,
  );
  expect(await errorIn(ui)).toBe(toasts[0]);
});
