import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import type { ActionSubjectContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantArrival, AssistantWaitedObject, AssistantWaitView, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { escapeHtml, icon, type PluginIconName, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { toastFailure } from "../browser-utils.js";
import { el, keyed, placer } from "./stage.js";
import type { Api, Host, Put, Session, View } from "./types.js";
import { waitNeedsPerson, waitStands } from "./wait-words.js";
import { goOnRequest } from "./work-objects.js";

const say: typeof globalThis.t.text = (key, args) => globalThis.t.text(key, args);
/** When something was: its time today, with its day otherwise. */
const moment = (iso: string): string => globalThis.format.date(iso, new Date(iso).toDateString() === new Date().toDateString() ? "time" : "datetime");

interface Line { readonly text: string; readonly under?: string; readonly listed: readonly (AssistantWaitedObject & { readonly change_id: string; readonly unsure?: true })[]; readonly keys: readonly string[] }
const key = (label: string, attrs: Record<string, string | true>, variant: "secondary" | "ghost" = "ghost") => renderButton({ label, size: "sm", variant, attrs });
const link = (label: string, href: string) => renderButton({ label, size: "sm", variant: "secondary", href });

/** Where it stands, in one sentence, with what the person can do about it beside it. `running`: a round is under way, and another is not begun now. */
function lineOf(wait: AssistantWaitView, running: boolean): Line {
  const { reason: what, changes, since, until } = wait, looked = changes.flatMap(({ change_id, looked }) => looked.map(one => ({ ...one, change_id }))), came = changes.flatMap(({ change_id, came }) => came.map(one => ({ ...one, change_id })));
  const now = running ? [] : [key(say("workbench.assistant-wait.now"), { "data-wait-now": true }, "secondary")], stop = key(say("workbench.assistant-wait.stop"), { "data-wait-stop": true });
  const service = changes.find(({ cut_off }) => cut_off)?.service ?? "", waiting = say("workbench.assistant-wait.waiting", { what }), count = came.length;
  switch (waitStands(wait)) {
    case "cant-tell": return { text: say("workbench.assistant-wait.cant-tell", { count, what }), under: say("workbench.assistant-wait.no-model"), listed: came, keys: [link(say("workbench.settings-knowledge.set-up-model"), "/settings/models"), stop] };
    case "account": return { text: say("workbench.assistant-wait.account", { service }), under: say("workbench.assistant-wait.account-why", { what }), listed: looked, keys: [link(say("workbench.connection-lines.sign-in-again"), "/settings/connections"), stop] };
    case "thing": return { text: say("workbench.assistant-wait.thing", { service }), under: say("workbench.assistant-wait.thing-why", { what }), listed: looked, keys: [link(say("workbench.assistant-wait.see-account"), "/settings/connections"), stop] };
    case "here": return { text: say("workbench.assistant-wait.here", { what }), under: say("workbench.assistant-wait.going-on"), listed: [], keys: [stop] };
    case "paused": return { text: say("workbench.assistant-wait.here", { what }), under: say("workbench.assistant-wait.paused"), listed: [], keys: [...now, stop] };
    case "unread": return { text: say("workbench.assistant-wait.here", { what }), under: say("workbench.assistant-wait.unread"), listed: [], keys: [...running ? [] : [key(say("workbench.assistant-wait.with-words"), { "data-wait-now": true }, "secondary")], key(say("workbench.assistant-wait.not-now"), { "data-wait-stop": true })] };
    case "blocked": return { text: say("workbench.assistant-wait.blocked", { what }), ...(wait.note ? { under: wait.note } : {}), listed: [], keys: [...now, stop] };
    case "expired": return { text: say("workbench.assistant-wait.expired", { until: moment(until ?? since), what }), under: say("workbench.assistant-wait.expired-why"), listed: looked, keys: [...wait.returns ? [key(say("workbench.assistant-wait.again"), { "data-wait-again": true }, "secondary")] : now, stop] };
    case "waiting": {
      const [change] = changes, problem = changes.find(({ problem }) => problem)?.problem;
      if (count && problem) return { text: waiting, under: say(problem === "unreadable" ? "workbench.assistant-wait.unreadable" : "workbench.assistant-wait.failed", { count }), listed: [...looked, ...came.filter(({ title }) => title)], keys: [...now, stop] };
      if (looked.length) return { text: waiting, under: say("workbench.assistant-wait.looked", { count: looked.length }), listed: looked, keys: [...now, stop] };
      const from = until ? say("workbench.assistant-wait.since-until", { since: moment(since), until: moment(until) }) : say("workbench.assistant-wait.since", { since: moment(since) });
      return { text: waiting, under: [changes.length === 1 ? change!.service : undefined, changes.length === 1 ? change!.stands : undefined, from].filter(Boolean).join(" · "), listed: [], keys: [...now, stop] };
    }
  }
}

/** Which of the things it is, whatever comes before it in the list by then. */
const listedKey = ({ change_id, kind, id, at }: Line["listed"][number]): string => JSON.stringify([change_id, kind, id, at]);
const glyphOf = (one: AssistantWaitedObject, glyph: (object: { subject: { kind: string } }) => string) => icon((one.icon ?? glyph({ subject: one })) as PluginIconName);
/** One thing that was looked at: what it is called, and that it is the one after all. Without a name it is not shown: nobody could tell which one it is. */
function drawListed(one: Line["listed"][number], glyph: Parameters<typeof glyphOf>[1]): string {
  const name = escapeHtml(one.title!), which = listedKey(one);
  return `<li>${glyphOf(one, glyph)}${one.opens ? `<button type="button" class="assistant-wait-name" data-wait-open="${escapeHtml(which)}">${name}</button>` : `<span class="assistant-wait-name">${name}</span>`}${one.unsure ? `<span class="assistant-wait-unsure">${escapeHtml(say("workbench.assistant-wait.unsure"))}</span>` : ""}<time datetime="${escapeHtml(one.at)}">${escapeHtml(moment(one.at))}</time>${key(say("workbench.assistant-wait.this-one"), { "data-wait-pick": which, "aria-label": say("workbench.assistant-wait.this-one-named", { name: one.title! }) })}</li>`;
}
function drawWait(wait: AssistantWaitView, line: Line, open: boolean, glyph: Parameters<typeof glyphOf>[1]): string {
  const listed = line.listed.some(({ title }) => title), id = `assistant-wait-${wait.wait_id}`;
  const under = !line.under ? "" : listed ? `<button type="button" class="assistant-wait-under" data-wait-list aria-expanded="${open}" aria-controls="${escapeHtml(id)}">${escapeHtml(line.under)}${icon("chevron-down")}</button>` : `<span class="assistant-wait-under">${escapeHtml(line.under)}</span>`;
  return `<div class="assistant-wait-line">${icon("clock")}<div class="assistant-wait-said"><span>${escapeHtml(line.text)}</span>${under}</div><div class="assistant-wait-keys">${line.keys.join("")}</div></div>${listed ? `<ul id="${escapeHtml(id)}"${open ? "" : " hidden"}>${line.listed.map(one => one.title ? drawListed(one, glyph) : "").join("")}</ul>` : ""}`;
}

/** What arrived, over what the Assistant made of it: one line that opens the thing itself. */
function arrivalText({ what, title, at, stands, picked }: AssistantArrival): string {
  const name = title ?? say("workbench.assistant-wait.nameless"), time = moment(at);
  if (picked) return say("workbench.assistant-wait.picked", { name });
  return what === "came" ? say("workbench.assistant-wait.came", { name, time }) : what === "gone" ? say("workbench.assistant-wait.gone", { name, time }) : stands ? say("workbench.assistant-wait.stands", { name, stands, time }) : say("workbench.assistant-wait.changed", { name, time });
}

/**
 * What a conversation waits for (120-4), at its end: a line each, which stays the last whatever else is talked about, with the ways out on the line itself. And the line that says
 * what arrived, at the head of the round that goes on from it.
 */
export function createWaits({ session, api, host, thread, glyph, reload, removed, adoptView, showWorkError, showObject, preview }: { session: Session; api: Api; host: Host; thread: HTMLElement; glyph: Parameters<typeof glyphOf>[1]; reload(): Promise<void>;
  /** Takes a line away without losing the place of whoever was on it. */
  removed(line: HTMLElement): void; adoptView(id: string, view: View): boolean; showWorkError(id: string, error: unknown): void; showObject(object: { subject: { kind: string; id: string }; title: string; open?: { surface: string; id: string } }): void; preview(target: object): boolean }) {
  /** The one list that is open, by its wait. */
  let opened: string | undefined;
  const path = (work: string, rest: string) => `/works/${encodeURIComponent(work)}${rest}`;
  const change = async (work: string, wait_id: string, body: object): Promise<void> => {
    const view = await api<View>(path(work, `/waits/${encodeURIComponent(wait_id)}`), "POST", body);
    if (session.curId === work) adoptView(work, view);
  };
  const again = async (work: string, wait_id: string) => { await change(work, wait_id, { change: "again" }); window.molisToast?.(say("workbench.assistant-wait.waits-again")); };
  const open = async (work: string, { opens, kind, id, title = "" }: AssistantWaitedObject): Promise<void> => {
    if (opens === "session") { host.openItem?.(EXTERNAL_SESSION_SURFACE, id, title); return; }
    if (opens === "file") { showObject({ subject: { kind, id }, title }); return; }
    const read = await api<Pick<ActionSubjectContext, "title" | "content" | "truncated" | "open" | "url">>(path(work, `/waited?${new URLSearchParams({ kind, id })}`), "GET");
    if (session.curId !== work) return;
    if (read.open) { showObject({ subject: { kind, id }, title: read.title, open: read.open }); return; }
    preview({ preview: { title: read.title, text: read.content, media_type: "text/plain", truncated: read.truncated, ...(read.url ? { source_url: read.url } : {}) } });
  };
  /** One press at a time on a line: the next means something else once this one is over. */
  const press = (node: HTMLElement, work: string, act: () => Promise<void>): void => {
    if (node.ariaBusy === "true") return;
    node.ariaBusy = "true";
    void act().catch(error => showWorkError(work, error)).finally(() => { node.ariaBusy = "false"; });
  };
  const pressed = (event: Event, node: HTMLElement, work: string, wait: AssistantWaitView, line: Line) => {
    const on = (name: string) => (event.target as Element).closest<HTMLElement>(`[data-wait-${name}]`), { wait_id, reason: what } = wait;
    const listed = on("open") ?? on("pick"), one = listed && line.listed.find(one => listedKey(one) === (listed.dataset.waitOpen ?? listed.dataset.waitPick));
    if (on("list")) { opened = opened === wait_id ? undefined : wait_id; draw(node, work, wait, line); node.querySelector<HTMLElement>("[data-wait-list]")?.focus({ preventScroll: true }); }
    else if (on("now")) press(node, work, async () => { await api("/send", "POST", { ...goOnRequest(session, say("workbench.assistant-wait.now-words", { what })), gives_up_wait: wait_id }); if (session.curId === work) await reload(); });
    else if (on("again")) press(node, work, () => again(work, wait_id));
    else if (on("stop")) press(node, work, async () => {
      await change(work, wait_id, { change: "stop" });
      window.molisToast?.(say("workbench.assistant-wait.stopped", { what }), wait.returns ? { undoLabel: say("workbench.assistant-wait.again"), undo: () => again(work, wait_id).catch(error => toastFailure(error)) } : {});
    });
    else if (one && on("pick")) press(node, work, () => change(work, wait_id, { change: "pick", picked: { change_id: one.change_id, kind: one.kind, id: one.id, at: one.at } }));
    else if (one) press(node, work, () => open(work, one));
  };
  const draw = (node: HTMLElement, work: string, wait: AssistantWaitView, line: Line) => {
    const html = drawWait(wait, line, opened === wait.wait_id, glyph);
    node.toggleAttribute("data-needs", waitNeedsPerson(wait));
    if (node.dataset.drawn !== html) {
      // A key that is still there after the line changed keeps the focus it had.
      const held = node.contains(document.activeElement) ? [...(document.activeElement as HTMLElement).attributes].find(({ name }) => name.startsWith("data-wait-")) : undefined;
      node.dataset.drawn = html; node.innerHTML = html;
      if (held) node.querySelector<HTMLElement>(`[${held.name}="${CSS.escape(held.value)}"]`)?.focus({ preventScroll: true });
    }
    node.onclick = event => pressed(event, node, work, wait, line);
  };
  return {
    /** The lines, last of all that the conversation shows. */
    put(work: AssistantWork | null, put: Put): void {
      const waits = work && !work.archived ? session.view?.waits ?? [] : [], group = waits.length ? keyed(thread, "data-waits", "", () => { const made = el("div", "assistant-waits"); made.setAttribute("role", "group"); made.setAttribute("aria-label", say("workbench.assistant-wait.list")); return made; }) : thread.querySelector<HTMLElement>(":scope > [data-waits]");
      if (!group) return;
      if (!waits.length) { removed(group); return; }
      const last = session.view!.rounds.at(-1), running = last !== undefined && !last.ended_at;
      for (const node of [...group.children] as HTMLElement[]) if (!waits.some(({ wait_id }) => wait_id === node.dataset.wait)) removed(node);
      const inOrder = placer(group);
      for (const wait of waits) { const node = keyed(group, "data-wait", wait.wait_id, () => el("div", "assistant-wait")); draw(node, work!.work_id, wait, lineOf(wait, running)); inOrder(node); }
      put(group);
    },
    /** What arrived, as the round that was told of it begins. */
    arrived(round: HTMLElement, work: AssistantWork, arrivals: readonly AssistantArrival[] | undefined, put: Put): void {
      if (!arrivals?.length) { round.querySelector(':scope > [data-entry="arrived"]')?.remove(); return; }
      const box = keyed(round, "data-entry", "arrived", () => el("div", "assistant-arrivals"));
      const html = arrivals.map((one, at) => { const words = `${glyphOf(one, glyph)}<span>${escapeHtml(arrivalText(one))}</span>`; return one.opens && one.what !== "gone" ? `<button type="button" data-came="${at}">${words}</button>` : `<p>${words}</p>`; }).join("");
      if (box.dataset.drawn !== html) { box.dataset.drawn = html; box.innerHTML = html; }
      box.onclick = event => { const at = (event.target as Element).closest<HTMLElement>("[data-came]")?.dataset.came; if (at !== undefined) press(box, work.work_id, () => open(work.work_id, arrivals[Number(at)]!)); };
      put(box);
    },
    /** Brings the line of the step that waits into view, from the board. Answers whether there is one. */
    show(node_id: string): boolean {
      const wait = session.view?.waits?.find(wait => wait.node_id === node_id), line = wait && thread.querySelector<HTMLElement>(`:scope > [data-waits] > [data-wait="${CSS.escape(wait.wait_id)}"]`);
      if (!line) return false;
      const still = matchMedia("(prefers-reduced-motion: reduce)").matches;
      line.scrollIntoView({ block: "center", behavior: still ? "auto" : "smooth" });
      line.querySelector<HTMLElement>(".assistant-wait-keys > *")?.focus({ preventScroll: true });
      if (!still) line.animate([{ boxShadow: "0 0 0 2px var(--accent)" }, { boxShadow: "0 0 0 2px transparent" }], 1300);
      return true;
    },
  };
}
