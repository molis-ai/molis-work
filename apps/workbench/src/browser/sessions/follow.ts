import { icon, renderButton, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ExternalSessionFollowView } from "@molis-ai/molis-work-contracts/services/sessions";
import { toastFailure } from "../browser-utils.js";
import { platformChangeReader, subscribeShellEvents } from "../shell-event-stream.js";
import { lookedAt } from "./changes.js";
import { sessionsApi, type SessionScopeWithMeta } from "./detail-view.js";

const uiText = globalThis.t;

interface Options {
  /** Where the line stands, under the page's title. */
  readonly el: HTMLElement;
  readonly projectId: string;
  /** Whether the page shows the project's own sessions, with something it may read. */
  shown(): boolean;
  scope(): SessionScopeWithMeta | null;
  /** The person changed something the list shows. */
  changed(): Promise<void>;
  /** Time to see whether anything is new; returning false skips the follow-up status read. */
  look(): Promise<boolean | void>;
  showUnfiled(): void;
  readonly signal?: AbortSignal;
}

/** The project's one word on following, said once and changed in the same place: there is no dialog and no other page for it. */
export function createSessionFollow({ el, projectId, shown, scope, changed, look, showUnfiled, signal }: Options) {
  let view: ExternalSessionFollowView | null = null, open = false, offerAi = true, busy = false, reading = 0;
  const ai = () => scope()?.project_ai_reads.find(row => row.project.project_id === projectId);

  const knob = (name: "following" | "ai", checked: boolean, title: string, note: string) => {
    const id = `sessions-follow-${name}`;
    return `<div class="sessions-knob"><div><strong id="${id}">${title}</strong><small id="${id}-note">${note}</small></div>${renderSwitch({ checked, attrs: { "data-follow-switch": name, "aria-labelledby": id, "aria-describedby": `${id}-note` } })}</div>`;
  };
  const aiKnob = (checked: boolean) => knob("ai", checked, uiText("workbench.sessions.follow.ai"), uiText("workbench.sessions.follow.ai-note"));

  function html(at: ExternalSessionFollowView): string {
    if (!at.since) {
      // The other switch is on to begin with, and says what it does. One the person set before keeps their word.
      const decided = ai();
      return `<section class="sessions-offer"><h2>${uiText("workbench.sessions.follow.offer")}</h2><p>${uiText("workbench.sessions.follow.offer-note")}</p>${
        aiKnob(decided?.decided_at ? decided.allowed : offerAi)}<div>${renderButton({ label: uiText.text("workbench.sessions.follow.turn-on"), variant: "primary", attrs: { "data-follow-on": true } })}</div></section>`;
    }
    if (!at.following) {
      return `<div class="sessions-follow-line"><span>${at.checked_at ? uiText("workbench.sessions.follow.off-at", { time: lookedAt(at.checked_at) }) : uiText("workbench.sessions.follow.off")}</span>${
        renderButton({ label: uiText.text("workbench.sessions.follow.turn-on-again"), variant: "secondary", size: "sm", attrs: { "data-follow-on": true } })}</div>`;
    }
    const allowed = ai()?.allowed ?? at.project_ai_read;
    return `<div class="sessions-follow-line"><button type="button" data-follow-open aria-expanded="${open}" aria-controls="sessions-follow-settings"><strong>${uiText("workbench.sessions.follow.name")}</strong><span>${
      uiText("workbench.sessions.follow.count", { count: at.sessions })}${allowed ? "" : ` · ${uiText("workbench.sessions.follow.just-you")}`}</span>${icon("chevron-down")}</button><time>${
      at.checked_at ? uiText("workbench.sessions.follow.checked", { time: lookedAt(at.checked_at) }) : uiText("workbench.sessions.follow.checking")}</time></div>
      <div class="sessions-follow-settings" id="sessions-follow-settings"${open ? "" : " hidden"}>${
      knob("following", true, uiText("workbench.sessions.follow.name"), uiText("workbench.sessions.follow.name-note"))}${aiKnob(allowed)}${
      at.unfiled ? `<p>${uiText("workbench.sessions.follow.unfiled", { count: at.unfiled })} <button type="button" data-follow-unfiled>${uiText("workbench.sessions.follow.file-them")}</button></p>` : ""}</div>`;
  }

  let drawn = "";
  function paint(): void {
    el.hidden = !shown() || !view;
    const next = el.hidden ? "" : html(view!);
    if (next === drawn) return;
    drawn = next;
    const held = el.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : null;
    el.innerHTML = next;
    const again = held?.followSwitch ? `[data-follow-switch="${held.followSwitch}"]` : held && "followOpen" in held ? "[data-follow-open]" : held ? "[data-follow-on],[data-follow-open]" : null;
    if (again) el.querySelector<HTMLElement>(again)?.focus({ preventScroll: true });
  }

  async function refresh(): Promise<void> {
    if (!shown()) { paint(); return; }
    const mine = ++reading;
    try {
      const next = await sessionsApi.follow({});
      if (mine === reading && !signal?.aborted) view = next;
    } catch { /* The list itself says when nothing can be read. */ }
    if (mine === reading) paint();
  }

  /** One change at a time; a refused one is said, and the switch goes back to what holds. */
  async function change(work: () => Promise<unknown>): Promise<void> {
    if (busy) return;
    busy = true;
    try { await work(); await changed(); }
    catch (error) { toastFailure(error, uiText.text("workbench.sessions.read-failed")); }
    finally { busy = false; drawn = ""; await refresh(); }
  }
  const allow = (allowed: boolean) => sessionsApi.projectAiReadSet(projectId, { allowed });
  const follow = async (following: boolean) => { ++reading; view = await sessionsApi.followSet({ following }); };

  el.addEventListener("click", event => {
    const target = event.target as Element;
    if (target.closest("[data-follow-open]")) { open = !open; paint(); }
    else if (target.closest("[data-follow-unfiled]")) showUnfiled();
    else if (target.closest("[data-follow-on]")) void change(async () => {
      const decided = ai(), first = !view?.since, wanted = el.querySelector<HTMLInputElement>('[data-follow-switch="ai"]')?.checked;
      if (first && wanted !== undefined && wanted !== (decided?.allowed ?? false)) await allow(wanted);
      await follow(true);
    });
  }, { signal });
  el.addEventListener("change", event => {
    const input = event.target as HTMLInputElement;
    if (input.dataset.followSwitch === "following") void change(() => follow(input.checked));
    // Before it is turned on, this is only what turning on will do.
    else if (input.dataset.followSwitch === "ai") { if (view?.since) void change(() => allow(input.checked)); else offerAi = input.checked; }
  }, { signal });
  // Each time the Host has looked at the sessions or something of them changed, and not in between. A page nobody sees then reads them once it is before the person again.
  let missed = false;
  const checked = () => {
    missed = document.hidden || !el.isConnected || !!el.closest("[data-surface-pool]");
    if (missed || !view || busy) return;
    void look().then(ok => { if (ok !== false) return refresh(); });
  };
  const caughtUp = () => { if (missed) checked(); };
  const stream = subscribeShellEvents(platformChangeReader("sessions-checked", checked, frame => frame.kind === "platform" && frame.topic === "sessions" && frame.partition_id === projectId, projectId));
  document.addEventListener("visibilitychange", caughtUp, { signal });
  document.addEventListener("molis-work:place-changed", caughtUp, { signal });
  signal?.addEventListener("abort", () => stream.close(), { once: true });
  return { refresh, paint, following: () => view?.following === true };
}
