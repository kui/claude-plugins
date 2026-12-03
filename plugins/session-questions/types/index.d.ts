export type ItemKind = "question" | "todo";

export type Item = {
  id: string;
  kind: ItemKind;
  title: string;
  body?: string;
  choices?: string[];
  createdAt: string;
};

declare module "claude-code" {
  interface PluginState {
    "session-questions": { items: Shaped<Item[]>; lastError: string | null };
  }
}
