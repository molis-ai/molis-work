import type { ExternalToolEntry } from "@molis-ai/molis-work-contracts/platform/external-tools";
import type { ExternalSessionRow } from "@molis-ai/molis-work-contracts/services/sessions";
import { icon } from "@molis-ai/molis-work-plugin-sdk/ui";

// The host projects a glyph name from the tool register. All artwork stays local.
const marks = new Map<string, string>([
  ["burst", '<g fill="currentColor">'+Array.from({length:12},(_,i)=>'<path transform="rotate('+(i*30+7)+' 12 12)" d="M10.7 12 10.6 '+(.25+(i%3)*.88)+' 12.9 '+(.37+(i%3)*.8)+' 13.3 12Z"/>').join('')+'<circle cx="12" cy="12" r="3"/></g>'],
  ["terminal-cloud", '<g fill="none" stroke="currentColor" stroke-width="1.95" stroke-linecap="round" stroke-linejoin="round"><path d="m7 10 3 2.6L7 15m5.5 0H17"/><path d="M5.5 19.7A5 5 0 0 1 2.2 12 6 6 0 0 1 8 5.8a6 6 0 0 1 10 1.6c4 .9 5.7 6.5 2 9.8-.8 1.8-2.6 2.5-4.6 2.5Z"/></g>'],
  ["sparkle", '<path fill="currentColor" d="M12 .5C12 5.7 18.2 12 23.5 12 18 12 12 18 12 23.5 12 18 6 12 .5 12 6 12 12 6 12 .5Z"/>'],
  ["monogram-k", '<g fill="currentColor"><path d="M2 3h4v18H2zm5.4 8.8L14.6 3H20l-7.6 8.8L20 21h-5.4Z"/><circle cx="20.5" cy="5" r="2.1" fill="var(--accent)"/></g>'],
  ["magnifier", '<g stroke="currentColor" stroke-width="2.7" fill="none"><circle cx="11" cy="11" r="8.1"/><path d="m12.5 13 8.6 8"/></g>'],
]);
export function sessionMark(tool: { readonly display_name: string; readonly session_feature?: ExternalToolEntry["session_feature"] }): string {
  const glyph = tool.session_feature?.glyph;
  const mark = glyph && marks.get(glyph);
  return mark ? `<svg class="sessions-mark" aria-hidden="true" data-mark="${glyph}" viewBox="0 0 24 24">${mark}</svg>` : icon("book");
}

/** What the page calls a session: one line, though a tool that names one after its first message hands over the whole message. */
export const sessionName = (row: Pick<ExternalSessionRow, "title" | "tool">): string => row.title?.trim().split(/\r?\n/u, 1)[0]!.trim() || row.tool.display_name;
