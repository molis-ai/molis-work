import type { createPermissions } from "./permissions.js";
import type { AssistantWorkReviewMount } from "../assistant-subtask-reviews.js";
import type { createReview } from "./review.js";
import type { ReadText, Host } from "./types.js";

interface Options {
  readText: ReadText;
  side: HTMLElement;
  reviews: ReturnType<typeof createReview>;
  permissions: ReturnType<typeof createPermissions>;
  island: HTMLElement;
  host: Host;
  showError: (error: unknown) => void;
}

export function createSubtaskEntry({ readText, side, reviews, permissions, island, host, showError }: Options) {

  let subtaskLifetime = new AbortController(), subtaskTicket = 0, releaseSubtaskAccount: (() => void) | undefined;
  const subtaskEntryId = (...target: string[]) => 'assistant-child-' + encodeURIComponent(JSON.stringify([host.route('/api/assistant'), ...target]));
  const closeSubtask = () => { subtaskTicket++; subtaskLifetime.abort(); subtaskLifetime = new AbortController(); };
  const loadSubtasks = () => new Promise<void>((resolve, reject) => {
    let script = document.querySelector<HTMLScriptElement>('script[data-assistant-subtasks]');
    if (script?.dataset.loaded === 'true') { resolve(); return; }
    const added = !script;
    if (!script) { script = document.createElement('script'); script.dataset.assistantSubtasks = ''; script.src = '/assets/molis-work-assistant-subtasks.js'; }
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
    const ticket = ++subtaskTicket, base = host.route('/api/assistant'), signal = subtaskLifetime.signal;
    const focus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const detail = { base, signal, focus, work_id, ...(child_id ? { parent_run_id, child_id } : {}), interaction: host.interaction,
      reviews: { mount: reviews.mountWorkReview, permission: permissions.openSubtaskPermission } satisfies AssistantWorkReviewMount };
    try {
      await loadSubtasks();
      if (signal.aborted || ticket !== subtaskTicket || account.preparing || !island.isConnected || base !== host.route('/api/assistant')) return;
      document.dispatchEvent(new CustomEvent('molis:assistant-subtask-open', { detail }));
    } catch (error) { if (!signal.aborted && ticket === subtaskTicket) showError(error); }
  };
  const disposeSubtask = () => { closeSubtask(); releaseSubtaskAccount?.(); };

  return { closeSubtask, openSubtask, subtaskEntryId, disposeSubtask };
}
