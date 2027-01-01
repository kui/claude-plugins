import { expect, mock, test } from "claude-code/testing";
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

// 順番を待つ間に、ほかの書き換えが $.state を変えた場合のテスト。

function savedList(id: string, title: string): string {
  return JSON.stringify([
    { id, kind: "question", title, createdAt: "2026-12-02" },
  ]);
}

function gate(): { wait: Promise<void>; open: () => void } {
  let open = (): void => {};
  const wait = new Promise<void>((resolve) => {
    open = resolve;
  });
  return { wait, open };
}

function setUp(on: Parameters<TestBody>[1], lists: Record<string, string>) {
  const faults: Faults = {};
  hookSession(on, faults);
  const saved = fakeStore(on, faults);
  for (const [id, json] of Object.entries(lists))
    saved.set(`items:${id}`, json);
  hookToast(on);
  const clock = mock.clock(on);
  return { faults, saved, clock };
}

const S2_LISTS: {
  name: string;
  lists: Record<string, string>;
  s2Titles: string[] | undefined;
}[] = [
  {
    name: "項目がある",
    lists: { s2: savedList("z", "S2") },
    s2Titles: ["S2"],
  },
  { name: "空の", lists: {}, s2Titles: undefined },
];

for (const { name, lists, s2Titles } of S2_LISTS) {
  test(`答えた質問を前の id の保存から消す間に呼んだ list が、${name} s2 の一覧を s1 に保存しない`, async ($, on) => {
    const { faults, saved, clock } = setUp(on, lists);
    const submit = gate();
    on("prompt.submit", async () => {
      await submit.wait;
      return { text: "ok" };
    });
    await start($);
    const q = await add($, { title: "Q", choices: ["yes"] });
    await add($, { title: "A" });
    const ui = await $.ui.mount({ ...PANE, surface: "desktop" });
    const pressed = ui.press({ key: `choice-${q}-0` });
    await clock.settle();

    faults.sessionId = "s2";
    const get = gate();
    faults.getGate = get.wait;
    submit.open();
    await clock.settle();
    const listed = call($, { action: "list" });
    await clock.settle();
    faults.sessionId = "s1";
    delete faults.getGate;
    get.open();
    await Promise.all([pressed, listed]);

    expect(savedTitles(saved)).toEqual(["A"]);
    expect(await titles(ui)).toEqual(["質問：A"]);
    expect(savedTitles(saved, "s2")).toEqual(s2Titles);
  });

  for (const action of ["list", "resolve"] as const) {
    test(`${name} s2 を読み込む間に s1 に戻っても、順番を待った ${action} が s1 の一覧を失わない`, async ($, on) => {
      const { faults, saved, clock } = setUp(on, lists);
      await start($);
      const a = await add($, { title: "A" });
      await add($, { title: "A2" });

      const set = gate();
      faults.setGate = set.wait;
      const added = add($, { title: "B" });
      await clock.settle();
      faults.sessionId = "s2";
      const first = call($, { action: "list" });
      // 先に list を順番に入れて、あとの操作がその後ろで待つようにする。
      await clock.settle();
      const second = call($, { action, id: a });
      await clock.settle();
      const get = gate();
      faults.getGate = get.wait;
      delete faults.setGate;
      set.open();
      await clock.settle();
      faults.sessionId = "s1";
      delete faults.getGate;
      get.open();
      await Promise.all([added, first, second]);

      expect(savedTitles(saved)).toEqual(
        {
          list: ["A", "A2", "B"],
          resolve: ["A2", "B"],
        }[action],
      );
      expect(savedTitles(saved, "s2")).toEqual(s2Titles);
    });
  }
}
