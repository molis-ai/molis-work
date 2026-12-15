import type { UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import type { SurfaceFocus } from "@molis-ai/molis-work-contracts/services/contextual";
import type { workRecordsFactory } from "../../scripts/client/work-records.js";

export interface PaneHost {
  translate: UiTextTool["text"];
  route(path: string): string;
  paneMessages: { fromParent(event: MessageEvent): boolean };
}

export interface ContextHost extends Omit<PaneHost, "paneMessages"> {
  showToast(message: string, error: boolean): void;
  openSearch?(query: string | undefined): void;
  width?(): number;
  records?: Pick<ReturnType<typeof workRecordsFactory>, "record" | "subject">;
}

export interface Source {
  pane: string;
  element: Element | null;
  frame: HTMLIFrameElement | null;
}

export interface ActiveFocus {
  focus: SurfaceFocus;
  source: Source;
  at: number;
}

export type SideFrame = (event: MessageEvent) => HTMLIFrameElement | null;
export type ShowError = (error: unknown) => void;
export type SelectionOnly = { surfaceOnly: true };

export function visible(element: Element | null): element is Element {
  return Boolean(element?.isConnected && element.getClientRects().length && !element.closest("[hidden]"));
}
