import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";

export function feedDisplayTitle(item: { item_id: string; title: string }): string {
  return item.title || tryUiText("feed.ui.untitled-message") || item.item_id;
}
