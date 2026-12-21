import { t as uiText, type MwSubtaskMessage } from "@molis-ai/molis-work-plugin-sdk/ui";
import { createSubtaskConversation, type SubtaskConversationSource } from "@molis-ai/molis-work-plugin-sdk/subtask-conversation";
import { assistantComposerLabels } from "../../assistant-composer-labels.js";
import { subtaskConversationLabels } from "../../subtask-conversation-labels.js";
import { subtaskSpecimenView, type SubtaskSpecimenState } from "../subtask-specimen-view.js";

/** Board-owned sample facts, consumed through the same public controller as a plugin. No task is started. */
function specimenDemo(sample: HTMLElement) {
  const initial = sample.dataset.subtaskDemoState as SubtaskSpecimenState;
  const failedInitially = Boolean(sample.querySelector("[data-subtask-feedback]")?.textContent);
  const root = sample.parentElement!;
  let failNext = false, sequence = 0;
  const receipts = new Set<string>();
  const targets = new Map<string, { state: SubtaskSpecimenState; draft: string; messages: MwSubtaskMessage[] }>(["writer", "mobile"].map(target => [target, { state: initial, draft: "", messages: [] }]));
  const adapters = new Map([...targets].map(([target, record]) => [target, {
    read: async () => record.draft, write: async (text: string) => { record.draft = text; },
  }] as const));
  const source: SubtaskConversationSource = {
    async read(target) {
      if (failNext) { failNext = false; throw new Error("board read failure"); }
      const record = targets.get(target)!, view = subtaskSpecimenView(record.state);
      return { state: "available", view: { ...view, target, binding: `${target}:${record.state}`, ...(target === "mobile" ? { title: uiText.text("workbench.subtask-conversation.nested"), parent: { target: "writer", title: uiText.text("workbench.subtask-conversation.task") }, children: [] } : {}), messages: [...view.messages, ...record.messages] } };
    },
    composer: view => ({
      kind: "ai", entry: `subtask-board-${initial}-${view.target}`, labels: { ...assistantComposerLabels(uiText.text, true), input: uiText.text("workbench.subtask-conversation.input") },
      sources: false, draft: { adapter: adapters.get(view.target)! }, receiver: () => ({ label: uiText.text(view.target === "mobile" ? "workbench.subtask-conversation.nested" : "workbench.subtask-conversation.writer"), icon: "user" }),
      submit: async input => { receipts.add(input.request_id); targets.get(view.target)!.messages.push({ id: `sent-${++sequence}`, role: "user", content: { text: input.text } }); return { state: "sent" }; },
    }),
    async check(target, requestId) { return receipts.has(requestId) ? { state: "applied" } : { state: "unknown", check: () => source.check(target, requestId, new AbortController().signal) }; },
    async act(view, action, requestId) {
      await new Promise(resolve => setTimeout(resolve, 150));
      receipts.add(requestId); targets.get(view.target)!.state = action.id === "stop" || action.id === "deny" ? "stopped" : "running";
      return { state: "applied" };
    },
  };
  const handle = createSubtaskConversation(root, { get labels() { return subtaskConversationLabels(); }, source,
    onBack: parent => { if (parent?.target === "writer") void handle.open("writer"); }, onClose() {} });
  const opened = handle.open("writer").then(async () => { if (failedInitially) { failNext = true; await handle.refresh(); } });
  root.querySelector<HTMLElement>(".mw-subtask")!.dataset.subtaskDemoState = initial;
  return {
    async reset() { await opened; for (const record of targets.values()) { record.state = initial; record.messages.length = 0; } failNext = false; await handle.open("writer"); },
    async history() { for (let n = 0; n < 80; n++) targets.get("writer")!.messages.push({ id: `history-${++sequence}`, role: "notice", content: { text: `${n + 1}. ${uiText.text("workbench.subtask-conversation.sample-reply")}` } }); await handle.refresh(); },
    async fail() { failNext = true; await handle.refresh(); },
    destroy: () => handle.destroy(),
  };
}

function mountSubtaskSpecimenDemo(): void {
  const section = document.getElementById("subtask-conversation");
  if (!section || !window.molisComposer) return;
  const demos = [...section.querySelectorAll<HTMLElement>(".mw-subtask")].map(specimenDemo);
  section.addEventListener("click", event => {
    const action = (event.target as Element).closest<HTMLElement>("[data-subtask-demo]")?.dataset.subtaskDemo;
    if (action === "history") void demos[0]!.history();
    if (action === "read-error") void demos[0]!.fail();
    if (action === "reset") demos.forEach(demo => { void demo.reset(); });
  });
  window.addEventListener("pagehide", () => demos.forEach(demo => demo.destroy()), { once: true });
}

mountSubtaskSpecimenDemo();
/**
 * The program of the board's 协作零件 section (apps/workbench/src/board/collab-specimens.ts), a proposal for review. The specimens
 * answer: a check counts when it has evidence, a topic switches, the Assistant's line changes, an answer folds the card to one
 * line (and comes back), and sending waits until every platform is reviewed. Words the program rebuilds come from the board's
 * translation channel (`#collab-words`).
 */
const root = document.getElementById("collab");
const t = globalThis.t.text;
const pressed = (node: Element) => node.getAttribute("aria-pressed") === "true";
const nodes = <T extends Element = HTMLElement>(scope: ParentNode, selector: string) => [...scope.querySelectorAll<T>(selector)];

function countRequirements(reqs: HTMLElement): void {
  const checks = nodes(reqs, ".mw-req__check"), done = checks.filter(pressed).length;
  const count = reqs.querySelector("[data-reqs-count]");
  if (count) count.textContent = `${done}/${checks.length}`;
  nodes(reqs, ".mw-reqs__bars i").forEach((bar, index) => bar.toggleAttribute("data-on", index < done));
}

function check(button: HTMLButtonElement): void {
  const row = button.closest<HTMLElement>(".mw-req"), reqs = button.closest<HTMLElement>("[data-collab-reqs]");
  if (!row || !reqs) return;
  const on = !pressed(button), title = row.querySelector(".mw-req__title")?.textContent ?? "";
  button.setAttribute("aria-pressed", String(on));
  button.setAttribute("aria-label", t(on ? "workbench.collab-specimens.title-verified-tap-to-uncheck" : "workbench.collab-specimens.title-check-it-once-verified", { title }));
  row.dataset.state = on ? "done" : "open";
  countRequirements(reqs);
}

function chooseTopic(topic: HTMLElement, scope: HTMLElement): void {
  nodes(scope, ".mw-topic").forEach((chip) => chip.setAttribute("aria-pressed", String(chip === topic)));
  topic.removeAttribute("data-unread");
  topic.querySelector(".mw-sr-only")?.remove();
  const status = scope.querySelector<HTMLElement>("[data-topic-status]"), to = scope.querySelector("[data-topic-to]");
  if (status) { status.textContent = topic.dataset.status ?? ""; status.dataset.tone = topic.dataset.tone ?? ""; }
  if (to) to.textContent = t("workbench.collab-section.to-name", { name: String(topic.firstChild?.textContent ?? "") });
}

function answer(card: HTMLElement, said: string | null): void {
  const result = card.querySelector<HTMLElement>("[data-brought-result]"), line = card.querySelector("[data-brought-said]");
  const fold = card.querySelector<HTMLElement>(".mw-brought__fold");
  if (!result || !line) return;
  if (said !== null) {
    // The focus goes to the visible result before the body folds away and leaves the tab order.
    line.textContent = said;
    result.hidden = false;
    result.querySelector("button")?.focus();
    card.toggleAttribute("data-answered", true);
    if (fold) fold.inert = true;
  } else {
    // Taking it back releases the fold before the answers are reached again.
    if (fold) fold.inert = false;
    card.removeAttribute("data-answered");
    result.hidden = true;
    card.querySelector<HTMLElement>("[data-answer]")?.focus();
  }
}

function review(button: HTMLElement): void {
  const box = button.closest<HTMLElement>("[data-collab-review]");
  if (!box || pressed(button)) return;
  button.setAttribute("aria-pressed", "true");
  const label = button.querySelector("[data-slot=button-label]");
  if (label) label.textContent = t("workbench.collab-section.reviewed");
  const looks = nodes(box, "[data-review]"), seen = looks.filter(pressed).length;
  const count = box.querySelector("[data-review-count]"), send = box.querySelector<HTMLButtonElement>("[data-review-send]");
  if (count) count.textContent = `${seen}/${looks.length}`;
  if (send) send.disabled = seen < looks.length;
}

if (root) {
  root.addEventListener("click", (event) => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const box = target.closest<HTMLButtonElement>(".mw-req__check");
    if (box && !box.disabled) { check(box); return; }
    const topic = target.closest<HTMLElement>(".mw-topic"), topics = topic?.closest<HTMLElement>("[data-collab-topics]");
    if (topic && topics) { chooseTopic(topic, topics); return; }
    const card = target.closest<HTMLElement>("[data-collab-brought]");
    const said = target.closest<HTMLElement>("[data-answer]");
    if (card && said) { answer(card, said.dataset.answer ?? ""); return; }
    if (card && target.closest("[data-brought-undo]")) { answer(card, null); return; }
    const look = target.closest<HTMLElement>("[data-review]");
    if (look) review(look);
  });
  // The Assistant preparing: one line that changes, never a spinner; still when motion is reduced. The interval is
  // symmetric: a re-run clears the one before it, and a removed root or a hidden page stops it.
  const STOP_KEY = Symbol.for("molis.work.collab-preparing.stop");
  const holder = document.documentElement as HTMLElement & { [STOP_KEY]?: () => void };
  holder[STOP_KEY]?.();
  const previous = Number(holder.dataset.collabPreparingTimer || 0);
  if (previous) clearInterval(previous);
  let line = root.querySelector<HTMLElement>("[data-preparing-line]");
  if (line && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    const LINE_KEYS = ["workbench.collab-section.read-zhe-s-document", "workbench.collab-section.checked-the-ready-capabilities", "workbench.collab-section.drew-a-first-plugin-sketch"] as const;
    const controller = new AbortController();
    let at = 0, timer = 0;
    const stop = () => {
      if (timer) { clearInterval(timer); timer = 0; }
      controller.abort();
      delete holder.dataset.collabPreparingTimer;
      if (holder[STOP_KEY] === stop) delete holder[STOP_KEY];
    };
    timer = window.setInterval(() => {
      if (!line || !line.isConnected) { stop(); return; }
      at = (at + 1) % LINE_KEYS.length;
      const next = line.cloneNode(false) as HTMLElement;
      next.textContent = t(LINE_KEYS[at]!);
      line.replaceWith(next);
      line = next;
    }, 1800);
    window.addEventListener("pagehide", stop, { once: true, signal: controller.signal });
    holder.dataset.collabPreparingTimer = String(timer);
    holder[STOP_KEY] = stop;
  }
}
