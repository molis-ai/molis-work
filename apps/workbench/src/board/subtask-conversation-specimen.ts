import { subtaskConversationLabels, assistantComposerLabels } from "@molis-ai/molis-work-app-workbench/board-parts";
import { escapeHtml, renderButton, renderComposer, t, renderSubtaskConversation } from "@molis-ai/molis-work-plugin-sdk/ui";
import { subtaskSpecimenView, type SubtaskSpecimenState } from "./subtask-specimen-view.js";

const say = (key: string) => t.text(`workbench.subtask-conversation.${key}`);
export function renderSubtaskSpecimen(state: SubtaskSpecimenState): string {
  const view = subtaskSpecimenView(state);
  const input = renderComposer({ kind: "ai", labels: { ...assistantComposerLabels(t.text, true), input: say("input") }, add: false,
    receiver: { label: say("writer"), icon: "user" }, ...(view.running ? { state: "running" as const } : {}),
    ...(view.inputUnavailable ? { disabled: { caption: view.status.label, reason: view.inputUnavailable } } : {}) });
  return renderSubtaskConversation({ view, labels: subtaskConversationLabels(), composerHtml: input }).replace('<section class=', `<section data-subtask-demo-state="${state}" class=`);
}
export function renderSubtaskConversationSection(): string {
  const states: readonly SubtaskSpecimenState[] = ["running", "round-ended", "answer", "approval", "stopped", "failed", "interrupted", "unavailable"];
  const tools = `<div class="mw-subtask-demo-tools">${["history", "read-error", "reset"].map(key => renderButton({ label: say(`demo-${key}`), variant: "secondary", size: "sm", attrs: { "data-subtask-demo": key } })).join("")}</div>`;
  const figures = states.map(state => `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(say(state))}</figcaption><div class="mw-subtask-specimen">${renderSubtaskSpecimen(state)}</div></figure>`).join("");
  const unreadable = renderSubtaskSpecimen("running").replace('<div class="mw-subtask__feedback" data-subtask-feedback role="status"></div>',
    `<div class="mw-subtask__feedback" data-subtask-feedback role="status">${escapeHtml(say("read-failed"))} ${renderButton({ label: say("retry"), variant: "link", attrs: { "data-subtask-retry": true } })}</div>`);
  return `<section class="mw-catalog__section" id="subtask-conversation" data-primitive="subtask-conversation"><h2>${escapeHtml(say("title"))}</h2>`
    + `<p class="mw-catalog__hint">${escapeHtml(say("specimen-note"))}</p><div class="mw-catalog__specimens mw-subtask-specimens">${figures}`
    + `<figure class="mw-catalog__specimen"><figcaption>${escapeHtml(say("read-failed"))}</figcaption><div class="mw-subtask-specimen">${unreadable}</div></figure></div>${tools}</section>`;
}
export const SUBTASK_SPECIMEN_STYLES = `
  .mw-subtask-specimens { grid-template-columns: repeat(auto-fit, minmax(min(100%, 330px), 1fr)); }
  .mw-subtask-demo-tools { display: flex; flex-wrap: wrap; gap: 8px; margin-block: 16px; }
  .mw-subtask-specimen { width: min(100%, 330px); height: 570px; min-width: 0; }
`;
