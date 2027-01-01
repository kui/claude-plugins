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
  mountBand,
  savedTitles,
  start,
  titles,
} from "./helpers";
import type { Faults } from "./helpers";

// 前の id の項目を消す場合と、投稿を待つ間に別の id へ移って元の id に戻る場合のテスト。

const S2 = JSON.stringify([
  { id: "z", kind: "todo", title: "S2", createdAt: "2026-12-02" },
]);

const LEFT =
  "前のセッションの保存から項目を消せませんでした。前のセッションに戻ると、この項目がもう一度表示されることがあります：";

type Sent = { text: string } | { drop: string };

async function setUp($: Parameters<TestBody>[0], on: Parameters<TestBody>[1]) {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  saved.set("items:s2", S2);
  const toasts = hookToast(on);
  const clock = mock.clock(on);
  // 投稿 1 件ごとに、終わらせる関数を順に入れる。
  const posts: ((sent: Sent) => void)[] = [];
  on(
    "prompt.submit",
    () =>
      new Promise<Sent>((resolve) => {
        posts.push(resolve);
      }),
  );
  const go = async (sessionId: string): Promise<void> => {
    faults.sessionId = sessionId;
    await start($);
  };
  await start($);
  return { faults, saved, toasts, clock, posts, go };
}

for (const where of ["ペイン", "帯"] as const) {
  for (const { kind, label } of [
    { kind: "question", label: "回答済み" },
    { kind: "todo", label: "済んだ" },
  ]) {
    test(`session.start が来ないまま id が変わっても、${where}の「${label}」ボタンは前の id の保存から消す`, async ($, on) => {
      const { faults, saved, toasts, go } = await setUp($, on);
      const added = await call($, { action: "add", kind, title: "X" });
      const x = /id (\w+) で追加/.exec(String(added.result))?.[1];
      await add($, { title: "A" });
      const ui =
        where === "帯"
          ? await mountBand($)
          : await $.ui.mount({ ...PANE, surface: "desktop" });
      if (where === "帯") await ui.press({ key: "toggle" });
      expect((await ui.find({ key: `done-${x}` }))?.props["label"]).toBe(label);

      faults.sessionId = "s2";
      await ui.press({ key: `done-${x}` });

      expect(savedTitles(saved)).toEqual(["A"]);
      expect(saved.get("items:s2")).toBe(S2);
      expect(await titles(ui)).toEqual(["やること：S2"]);
      expect(toasts).toEqual([]);

      await go("s1");
      expect(await titles(ui)).toEqual(["質問：A"]);
    });
  }
}

test("resolve が順番を待つ間に id が変わっても、確かめた id の保存から消す", async ($, on) => {
  const { faults, saved, clock } = await setUp($, on);
  const q = await add($, { title: "Q" });
  await add($, { title: "A" });

  let release = (): void => {};
  faults.setGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const added = add($, { title: "B" });
  await clock.settle();
  const resolved = call($, { action: "resolve", id: q });
  await clock.settle();
  faults.sessionId = "s2";
  delete faults.setGate;
  release();
  await added;

  expect(String((await resolved).result)).toMatch(
    new RegExp(`^id ${q} を消しました。\\n- \\[z\\] \\(やること\\) S2$`),
  );
  expect(savedTitles(saved)).toEqual(["A", "B"]);
  expect(saved.get("items:s2")).toBe(S2);
});

for (const method of ["get", "set"] as const) {
  test(`前の id の保存の store.${method} に失敗したら、「回答済み」ボタンはトーストで知らせ、戻ったときに消す`, async ($, on) => {
    const { faults, saved, toasts, go } = await setUp($, on);
    const q = await add($, { title: "Q" });
    await add($, { title: "A" });
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });

    faults.sessionId = "s2";
    faults[method] = true;
    faults.key = "items:s1";
    await ui.press({ key: `done-${q}` });

    expect(toasts).toHaveLength(1);
    expect(toasts[0]?.startsWith(LEFT)).toBe(true);
    // 前のセッションの失敗を、新しいセッションの一覧の上に出さない。
    expect(await errorIn(ui)).toBeUndefined();
    expect(savedTitles(saved)).toEqual(["Q", "A"]);

    delete faults[method];
    await go("s1");
    expect(await titles(ui)).toEqual(["質問：A"]);
    expect(savedTitles(saved)).toEqual(["A"]);
  });
}

test("前の id の保存から消せなかったことを、resolve の結果でも伝える", async ($, on) => {
  const { faults, clock } = await setUp($, on);
  const q = await add($, { title: "Q" });

  let release = (): void => {};
  faults.setGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const added = add($, { title: "B" });
  await clock.settle();
  const resolved = call($, { action: "resolve", id: q });
  await clock.settle();
  faults.sessionId = "s2";
  faults.get = true;
  faults.key = "items:s1";
  release();
  await added;

  expect(
    String((await resolved).result)
      .split("\n")
      .at(-1),
  ).toMatch(new RegExp(`^${LEFT}.*read failed`));
});

test("前の id の保存から消すときに、前に消せなかった項目も消す", async ($, on) => {
  const { faults, saved, posts, clock } = await setUp($, on);
  const q = await add($, { title: "Q" });
  const r = await add($, { title: "R", choices: ["yes"] });
  await add($, { title: "A" });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${r}-0` });
  await clock.settle();

  faults.sessionId = "s2";
  faults.set = true;
  faults.key = "items:s1";
  await ui.press({ key: `done-${q}` });
  delete faults.set;
  posts[0]?.({ text: "ok" });
  await pressed;

  expect(savedTitles(saved)).toEqual(["A"]);
});

test("id を読めずに消せなかった項目は、次の書き換えで消す", async ($, on) => {
  const { faults, saved, posts, clock } = await setUp($, on);
  const q = await add($, { title: "Q", choices: ["yes"] });
  await add($, { title: "A" });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  faults.sessionIdFails = true;
  posts[0]?.({ text: "ok" });
  await pressed;
  expect(await titles(ui)).toEqual(["質問：A"]);

  delete faults.sessionIdFails;
  await add($, { title: "B" });
  expect(await titles(ui)).toEqual(["質問：A", "質問：B"]);
  expect(savedTitles(saved)).toEqual(["A", "B"]);
});

// 回答の投稿を待つ間に s2 へ移り、s1 に戻ったところまで進める。
async function returnWhilePosting(
  $: Parameters<TestBody>[0],
  on: Parameters<TestBody>[1],
  unreadable = false,
) {
  const env = await setUp($, on);
  const { faults, clock, go } = env;
  const q = await add($, { title: "Q", choices: ["yes"] });
  await add($, { title: "A" });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  const pressed = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  await go("s2");
  if (unreadable) {
    faults.get = true;
    faults.key = "items:s1";
  }
  await go("s1");
  return { ...env, ui, q, pressed };
}

test("投稿を待つ間に別の id へ移って戻っても、待っている質問は表示しない", async ($, on) => {
  const { saved, toasts, posts, ui, q, pressed } = await returnWhilePosting(
    $,
    on,
  );

  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(await ui.find({ key: `choice-${q}-0` })).toBeUndefined();
  const listed = await call($, { action: "list" });
  expect(String(listed.result)).toMatch(/^- \[\w+\] \(質問\) A$/);
  // 待つ間にアプリが終了しても質問が戻るように、保存には残す。
  expect(savedTitles(saved)).toEqual(["Q", "A"]);

  posts[0]?.({ text: "ok" });
  await pressed;
  expect(posts).toHaveLength(1);
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(savedTitles(saved)).toEqual(["A"]);
  expect(toasts).toEqual([]);
});

test("別の id へ移って戻ったあとで投稿に失敗したら、質問を表示に戻し、もう一度回答できる", async ($, on) => {
  const { saved, posts, clock, ui, q, pressed } = await returnWhilePosting(
    $,
    on,
  );

  posts[0]?.({ drop: "stopped" });
  await pressed;
  expect(await titles(ui)).toEqual(["質問：Q", "質問：A"]);
  expect(await errorIn(ui)).toBe(
    "「Q」への回答を投稿できませんでした：stopped",
  );
  expect(savedTitles(saved)).toEqual(["Q", "A"]);

  const again = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  posts[1]?.({ text: "ok" });
  await again;
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(savedTitles(saved)).toEqual(["A"]);
});

test("戻ったときの読み込みに失敗していても、投稿できた質問は読み込めたあとに表示しない", async ($, on) => {
  const { faults, saved, posts, ui, pressed } = await returnWhilePosting(
    $,
    on,
    true,
  );

  posts[0]?.({ text: "ok" });
  await pressed;
  expect(savedTitles(saved)).toEqual(["Q", "A"]);

  delete faults.get;
  await call($, { action: "list" });
  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(savedTitles(saved)).toEqual(["A"]);
});

test("投稿できた質問は、読み込みの途中でも一覧に入れない", async ($, on) => {
  const written: string[] = [];
  on("state.set", (_, e, next) => {
    const { key, value } = e as { key: string; value: unknown };
    if (key === "items") written.push(JSON.stringify(value));
    return next(e);
  });
  const { faults, posts, pressed } = await returnWhilePosting($, on, true);
  posts[0]?.({ text: "ok" });
  await pressed;
  delete faults.get;
  written.length = 0;
  await call($, { action: "list" });

  expect(written.join("\n")).toContain('"title":"A"');
  expect(written.join("\n")).not.toContain('"title":"Q"');
});

test("戻ったときの読み込みに失敗し、投稿にも失敗した質問は、読み込めたあとに表示する", async ($, on) => {
  const { faults, saved, posts, ui, pressed } = await returnWhilePosting(
    $,
    on,
    true,
  );

  posts[0]?.({ drop: "stopped" });
  await pressed;
  delete faults.get;
  await call($, { action: "list" });
  expect(await titles(ui)).toEqual(["質問：Q", "質問：A"]);
  expect(savedTitles(saved)).toEqual(["Q", "A"]);
});

test("保存に失敗したまま別の id へ移って戻っても、消した項目は表示しない", async ($, on) => {
  const { faults, saved, go } = await setUp($, on);
  const q = await add($, { title: "Q" });
  await add($, { title: "A" });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });

  faults.set = true;
  await call($, { action: "resolve", id: q });
  delete faults.set;
  await go("s2");
  await go("s1");

  expect(await titles(ui)).toEqual(["質問：A"]);
  expect(savedTitles(saved)).toEqual(["A"]);
});

test("resolve が一覧を読み込む間に id が変わっても、項目を見つけた id の保存から消す", async ($, on) => {
  const { faults, saved, clock, go } = await setUp($, on);
  const q = await add($, { title: "Q" });
  await add($, { title: "A" });
  await go("s2");

  faults.sessionId = "s1";
  let release = (): void => {};
  faults.setGate = new Promise<void>((resolve) => {
    release = resolve;
  });
  const resolved = call($, { action: "resolve", id: q });
  await clock.settle();
  faults.sessionId = "s2";
  delete faults.setGate;
  release();

  expect((await resolved).deny).toBeUndefined();
  expect(savedTitles(saved)).toEqual(["A"]);
  expect(saved.get("items:s2")).toBe(S2);
});

for (const button of ["回答済み", "回答の選択肢"] as const) {
  for (const stopAt of ["unread", "items"] as const) {
    test(`「${button}」ボタンで前の id の保存から消したあと、${stopAt} を書けずに止まって元の id に戻っても、項目は戻らない`, async ($, on) => {
      let isArmed = false;
      let saved = new Map<string, string>();
      on("state.set", (_, e, next) => {
        const isRemoved = !savedTitles(saved)?.includes("Q");
        if (isArmed && isRemoved && (e as { key: string }).key === stopAt) {
          isArmed = false;
          return { deny: "stopped" };
        }
        return next(e);
      });
      const env = await setUp($, on);
      const { faults, posts, clock, go } = env;
      saved = env.saved;
      const q = await add($, { title: "Q", choices: ["yes"] });
      await add($, { title: "A" });
      const ui = await $.ui.mount({ ...PANE, surface: "desktop" });

      faults.sessionId = "s2";
      isArmed = true;
      const key = button === "回答済み" ? `done-${q}` : `choice-${q}-0`;
      const pressed = ui.press({ key }).catch(() => undefined);
      await clock.settle();
      posts[0]?.({ text: "ok" });
      await pressed;
      expect(isArmed).toBe(false);
      expect(savedTitles(saved)).toEqual(["A"]);

      await go("s1");
      expect(await titles(ui)).toEqual(["質問：A"]);
      expect(savedTitles(saved)).toEqual(["A"]);
      expect(saved.get("items:s2")).toBe(S2);
    });
  }
}

for (const method of ["state.get", "state.set"] as const) {
  test(`選択肢ボタンを押したあと、投稿する前に一覧の ${method} に失敗したら、質問を表示に戻して知らせる`, async ($, on) => {
    let isArmed = false;
    on("state.set", (_, e, next) => {
      const { key } = e as { key: string };
      if (isArmed && method === "state.set" && key === "items") {
        isArmed = false;
        return { deny: "stopped" };
      }
      return next(e);
    });
    on("state.get", (_, e, next) => {
      const { key } = e as { key: string };
      if (isArmed && method === "state.get" && key === "items") {
        isArmed = false;
        return { deny: "stopped" };
      }
      return next(e);
    });
    const { saved, toasts, posts, clock } = await setUp($, on);
    const q = await add($, { title: "Q", choices: ["yes"] });
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });

    isArmed = true;
    await ui.press({ key: `choice-${q}-0` }).catch(() => undefined);

    expect(isArmed).toBe(false);
    expect(posts).toHaveLength(0);
    expect(await titles(ui)).toEqual(["質問：Q"]);
    expect(toasts).toHaveLength(1);
    expect(toasts[0]).toMatch(
      /^「Q」への回答を投稿できませんでした：.*stopped/,
    );
    expect(await errorIn(ui)).toBe(toasts[0]);

    const again = ui.press({ key: `choice-${q}-0` });
    await clock.settle();
    posts[0]?.({ text: "ok" });
    await again;
    expect(posts).toHaveLength(1);
    expect(saved.has("items:s1")).toBe(false);
  });
}

test("保存できた削除の記録と、終わった投稿の印は $.state に残さない", async ($, on) => {
  const last = new Map<string, unknown>();
  on("state.set", (_, e, next) => {
    const { key, value } = e as { key: string; value: unknown };
    last.set(key, value);
    return next(e);
  });
  const { faults, posts, ui, pressed } = await returnWhilePosting($, on);
  expect(last.get("sending")).toHaveLength(1);
  posts[0]?.({ text: "ok" });
  await pressed;
  expect(last.get("sending")).toEqual([]);
  expect(last.get("removed")).toEqual([]);

  const r = await add($, { title: "R" });
  faults.sessionId = "s2";
  last.delete("removed");
  await ui.press({ key: `done-${r}` });
  expect(last.get("removed")).toEqual([]);
});

test("投稿を待ったままワーカーが起動し直されたら、質問を表示に戻し、もう一度回答できる", async ($, on) => {
  // $.state は残り、印を付けた側のモジュールだけが新しくなった状態を作る。
  let isOld = true;
  on("state.set", (_, e, next) =>
    isOld && (e as { key: string }).key === "sending"
      ? next({
          ...e,
          value: (e.value as { id: string }[]).map((one) => ({
            ...one,
            by: "前のワーカー",
          })),
        } as never)
      : next(e),
  );
  const { saved, posts, clock } = await setUp($, on);
  const q = await add($, { title: "Q", choices: ["yes"] });
  const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
  // 前のワーカーの投稿は終わらない。
  void ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  isOld = false;
  await start($);

  expect(await titles(ui)).toEqual(["質問：Q"]);
  expect(savedTitles(saved)).toEqual(["Q"]);
  const again = ui.press({ key: `choice-${q}-0` });
  await clock.settle();
  expect(posts).toHaveLength(2);
  expect(await titles(ui)).toEqual([]);
  posts[1]?.({ text: "ok" });
  await again;
  expect(saved.has("items:s1")).toBe(false);
});
