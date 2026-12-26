import type { AssistantActivity } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createPermissions } from "./permissions.js";
import type { AssistantWorkReviewMount } from "../assistant-subtasks.js";
import type { createReview } from "./review.js";
import type { ReadText, Host } from "./types.js";

export interface AssistantTaskPage {
  root: HTMLElement;
  input: HTMLElement;
  activityLine(item: AssistantActivity): string;
  openSession(open: { surface: string; id: string }, title: string, project: string): void;
  back(): void;
  close(): void;
  handle?: { show(target: string, from: HTMLElement | null): void; hide(): void; refresh(): void };
}

interface Options {
  page: AssistantTaskPage;
  readText: ReadText;
  side: HTMLElement;
  reviews: ReturnType<typeof createReview>;
  permissions: ReturnType<typeof createPermissions>;
  island: HTMLElement;
  host: Host;
  base(): string;
  showError: (error: unknown) => void;
}

export function createSubtaskEntry({ readText, side, reviews, permissions, island, host, showError, page, base: address }: Options) {

  let subtaskLifetime = new AbortController(), subtaskTicket = 0, releaseSubtaskAccount: (() => void) | undefined;
  const subtaskEntryId = (...target: string[]) => 'assistant-child-' + encodeURIComponent(JSON.stringify([address(), ...target]));
  const closeSubtask = () => { subtaskTicket++; subtaskLifetime.abort(); subtaskLifetime = new AbortController(); };
  // What an AI says there is drawn by the platform's Markdown reader, which the shell needs nowhere else.
  const loadSubtasks = () => Promise.all(['assistant-subtasks', 'rich-text'].map(loadPart));
  const loadPart = (part: string) => new Promise<void>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>(`script[data-page-part="${part}"]`);
    if (script?.dataset.loaded === 'true') { resolve(); return; }
    const added = !script;
    if (!script) { script = document.createElement('script'); script.dataset.pagePart = part; script.src = `/assets/molis-work-${part}.js`; }
    const loaded = () => { cleanup(); script.dataset.loaded = 'true'; resolve(); };
    const failed = () => { cleanup(); script.remove(); reject(new Error(readText('workbench.subtask-conversation.not-available'))); };
    const cleanup = () => { script.removeEventListener('load', loaded); script.removeEventListener('error', failed); };
    script.addEventListener('load', loaded); script.addEventListener('error', failed);
    if (added) document.head.append(script);
  });
  const openSubtask = async (work_id: string, parent_run_id?: string, child_id?: string) => {
    const account = globalThis.molisWorkAccountTransition;
    if (!account || account.preparing || !island.isConnected) return;
    releaseSubtaskAccount ??= account.page(side, async () => {}, () => subtaskLifetime.abort(), () => {});
    const ticket = ++subtaskTicket, base = address(), signal = subtaskLifetime.signal;
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const detail = { base, signal, focus, page, work_id, ...(child_id ? { parent_run_id, child_id } : {}), interaction: host.interaction,
      reviews: { mount: reviews.mountWorkReview, permission: permissions.openSubtaskPermission } satisfies AssistantWorkReviewMount };
    try {
      await loadSubtasks();
      if (signal.aborted || ticket !== subtaskTicket || account.preparing || !island.isConnected || base !== address()) return;
      document.dispatchEvent(new CustomEvent('molis:assistant-subtask-open', { detail }));
    } catch (error) { if (!signal.aborted && ticket === subtaskTicket) { page.back(); showError(error); } }
  };
  const hideSubtask = () => { subtaskTicket++; page.handle?.hide(); };
  const disposeSubtask = () => { closeSubtask(); releaseSubtaskAccount?.(); };

  return { closeSubtask, hideSubtask, openSubtask, subtaskEntryId, disposeSubtask };
}
