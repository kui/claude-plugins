export type ItemKind = "question" | "todo";

export type Item = {
  id: string;
  kind: ItemKind;
  title: string;
  body?: string;
  choices?: string[];
  createdAt: string;
};

// 回答の投稿を待っている項目。by は投稿しているモジュールの印。
export type Sending = { id: string; by: string };

export type Addition = { sessionId: string; item: Item };

export type Removal = { sessionId: string; id: string };

declare module "claude-code" {
  interface PluginState {
    "session-questions": {
      items: Shaped<Item[]>;
      lastError: string | null;
      owner: string | null;
      unread: boolean;
      absent: boolean;
      sending: Sending[];
      removed: Removal[];
      added: Addition[];
      bandExpanded: boolean;
    };
  }
}
