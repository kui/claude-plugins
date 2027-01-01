export type ItemKind = "question" | "todo";

export type Item = {
  id: string;
  kind: ItemKind;
  title: string;
  body?: string;
  choices?: string[];
  createdAt: string;
  // 回答の投稿を待っている間だけ $.state で付ける。$.store には書かない。
  sending?: true;
};

declare module "claude-code" {
  interface PluginState {
    "session-questions": {
      items: Shaped<Item[]>;
      lastError: string | null;
      owner: string | null;
      unread: boolean;
      bandExpanded: boolean;
    };
  }
}
