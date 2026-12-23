import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml } from "@molis-ai/molis-work-plugin-sdk/ui";


/**
 * The bundle's entry (dist/runtime-panel-client.js): what runs on its own here (specs/proactive-assistant/resident-runtime-design.md §4),
 * read from `/api/runtime/overview`. On the Home it is the notice of what was missed, with 「现在做」 and 「跳过」, and once how many
 * missed runs went seven days without a decision and were skipped on their own until 「知道了」, drawn with the catalog's parts. Their
 * markup is written out here rather than taken from the SDK's renderers, whose alert brings the state ring (about 5 KB) into a bundle
 * that is inlined into the page.
 */

interface Run { run_id: string; title: string; due_at: string; project_id: string; needs: string[]; waiting?: boolean;
  missed_at?: string; source: { scope_project_id: string | null; provider_id: string; surface: string; title: string } }
interface Gap { from: string; to: string; cause: "quit" | "crash" | "sleep" }
interface Expired { count: number; through: string; sources: Array<{ title: string; count: number }> }
interface Overview { updating?: boolean; state: "running"; waiting: { network: boolean; model: boolean }; gaps: Gap[]; upcoming: Run[]; missed: Run[]; expired: Expired;
  unavailable_sources: Array<{ project_id: string | null; provider_id: string | null; code: string }> }

const page = globalThis as typeof globalThis & { molisWorkRequest?: UiRequest };

const language = () => document.documentElement.lang || undefined;
function when(value: string): string {
  const at = new Date(value), now = new Date();
  const time = new Intl.DateTimeFormat(language(), { hour: "2-digit", minute: "2-digit" }).format(at);
  if (at.toDateString() === now.toDateString()) return time;
  return new Intl.DateTimeFormat(language(), { month: "numeric", day: "numeric", hour: "2-digit", minute: "2-digit" }).format(at);
}

/** The stretch the missed runs fall in, in the person's words: asleep, or the hours it was not running. */
function missedTitle(view: Overview): string {
  const count = view.missed.length, latest = view.gaps[0];
  if (latest?.cause === "sleep") return globalThis.t.text("workbench.runtime-panel.missed-during-sleep", { count });
  if (latest) return globalThis.t.text("workbench.runtime-panel.missed-while-stopped", { from: when(latest.from), to: when(latest.to), count });
  return globalThis.t.text("workbench.runtime-panel.missed", { count });
}

/** Which owners skipped how many, in the person's words: 「定时任务 2 件 · Feed 来源 1 件」. */
const expiredSources = (expired: Expired) => expired.sources.map(source => globalThis.t.text("workbench.runtime-panel.expired-source", { title: source.title, count: source.count })).join(" · ");
const seenAttrs = (expired: Expired) => ({ "data-runtime-expired-seen": expired.through });
const decideAttrs = (run: Run, decision: "run_now" | "skip") => ({ "data-runtime-decide": decision, "data-run": run.run_id, "data-provider": run.source.provider_id,
  "data-scope": run.source.scope_project_id ?? "" });

// ---- the Home: the notice above the brief, in the catalog's parts ----
const attributes = (attrs: Record<string, string>) => Object.entries(attrs).map(([key, value]) => ` ${key}="${escapeHtml(value)}"`).join("");
const mwButton = (label: string, attrs: Record<string, string>, primary = false) =>
  `<button type="button" class="mw-btn mw-btn--${primary ? "primary" : "secondary"} mw-btn--sm" data-slot="button"${attributes(attrs)}><span data-slot="button-label">${escapeHtml(label)}</span></button>`;

function renderHomeExpired(expired: Expired, updated = false): string {
  if (!expired.count) return "";
  const notice = updated ? `<p role="status" data-runtime-expired-notice>${escapeHtml(globalThis.t.text("workbench.runtime-panel.expired-updated"))}</p>` : "";
  return `<div class="mw-alert" data-slot="alert" role="status" data-runtime-expired><strong>${escapeHtml(globalThis.t.text("workbench.runtime-panel.expired", { count: expired.count }))}</strong><div class="runtime-rows"><div class="mw-dir-row mw-dir-row--meta runtime-row" data-runtime-row="expired"><span class="mw-dir-row__copy"><span class="mw-dir-row__headline">${escapeHtml(expiredSources(expired))}</span></span><span class="runtime-row__actions">${mwButton(globalThis.t.text("workbench.runtime-panel.expired-seen"), seenAttrs(expired))}</span></div></div>${notice}</div>`;
}

function renderHome(view: Overview, handled: boolean, expiredUpdated: boolean): string {
  const expired = renderHomeExpired(view.expired, expiredUpdated);
  if (!view.missed.length) return (handled ? `<div class="mw-alert mw-alert--success" data-slot="alert" role="status"><strong>${escapeHtml(globalThis.t.text("workbench.runtime-panel.all-handled"))}</strong></div>` : "") + expired;
  const rows = view.missed.map(run => {
    const title = escapeHtml(run.title);
    return `<div class="mw-dir-row mw-dir-row--meta runtime-row" data-runtime-row="${escapeHtml(run.run_id)}"><span class="mw-dir-row__copy"><span class="mw-dir-row__headline"><strong title="${title}">${title}</strong></span><small>${escapeHtml(run.source.title)} · ${escapeHtml(when(run.due_at))}</small></span><span class="runtime-row__actions">${mwButton(globalThis.t.text("workbench.runtime-panel.run-now"), decideAttrs(run, "run_now"), true)}${mwButton(globalThis.t.text("workbench.runtime-panel.skip"), decideAttrs(run, "skip"))}</span></div>`;
  }).join("");
  return `<div class="mw-alert mw-alert--warning" data-slot="alert"><strong>${escapeHtml(missedTitle(view))}</strong><div class="runtime-rows">${rows}</div></div>${expired}`;
}

const root = document.querySelector<HTMLElement>("[data-runtime-panel]"), request = page.molisWorkRequest;
if (root && request) {
  const body = root.querySelector<HTMLElement>("[data-runtime-body]")!;
  let view: Overview | null = null, hadMissed = false, expiredUpdated = false;
  let stream: { close(): void } | undefined;
  const stopStream = () => { stream?.close(); stream = undefined; };
  const watchUpdate = () => {
    if (stream) return;
    const onFrame = (frame: { kind?: string; topic?: string }) => {
      if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "overview")) void load();
    };
    if (globalThis.molisWorkSubscribeShellEvents) {
      stream = globalThis.molisWorkSubscribeShellEvents({ frame: onFrame });
    } else if (typeof EventSource === "function") {
      const source = new EventSource("/api/events");
      const listener = (event: MessageEvent<string>) => {
        try { onFrame(JSON.parse(event.data) as { kind?: string; topic?: string }); } catch { /* ignore malformed frame */ }
      };
      source.addEventListener("platform", listener);
      source.addEventListener("reset", listener);
      stream = { close: () => source.close() };
    }
  };
  const paint = () => {
    if (!view) return;
    body.innerHTML = renderHome(view, !view.updating && hadMissed && !view.missed.length, expiredUpdated);
    // 「正在刷新」 never opens the panel on its own: it says nothing, yet would push the list below by a line and back again a moment
    // later, under a pointer on its way to the filter. For the same reason it keeps an open panel open (the last missed run handled
    // mid-refresh) until the refresh says what is left.
    const shown = Boolean(body.innerHTML) || (Boolean(view.updating) && !root.hidden);
    if (view.updating && shown) {
      const status = document.createElement("p");
      status.setAttribute("role", "status");
      status.textContent = globalThis.t.text("workbench.home.refreshing");
      body.append(status);
    }
    root.hidden = !shown;
  };
  const load = async (updated = false): Promise<boolean> => {
    // The Host is not answering: the Home page says nothing.
    try {
      view = await request("/api/runtime/overview") as Overview;
      hadMissed ||= view.missed.length > 0;
      expiredUpdated = updated && view.expired.count > 0;
      paint();
      if (view.updating) watchUpdate();
      else stopStream();
      return true;
    } catch {
      return false;
    }
  };
  body.addEventListener("click", async event => {
    const target = event.target as Element | null;
    const choice = target?.closest<HTMLButtonElement>("[data-runtime-decide]");
    if (choice) {
      const line = choice.closest<HTMLElement>("[data-runtime-row]"), controls = line?.querySelectorAll("button") ?? [];
      controls.forEach(control => { control.disabled = true; });
      line?.querySelector("[data-runtime-failed]")?.remove();
      try {
        await request("/api/runtime/runs/decide", { method: "POST", body: { scope_project_id: choice.dataset.scope || null, provider_id: choice.dataset.provider,
          run_id: choice.dataset.run, decision: choice.dataset.runtimeDecide }, fallback: globalThis.t.text("workbench.runtime-panel.decide-failed") });
        if (view) {
          view = { ...view, missed: view.missed.filter(run => run.run_id !== choice.dataset.run
            || run.source.provider_id !== choice.dataset.provider || run.source.scope_project_id !== (choice.dataset.scope || null)) };
          paint();
        }
      } catch (error) {
        controls.forEach(control => { control.disabled = false; });
        const failed = document.createElement("small");
        failed.className = "runtime-failed";
        failed.setAttribute("role", "alert");
        failed.dataset.runtimeFailed = "";
        request.show(failed, error, globalThis.t.text("workbench.runtime-panel.decide-failed"));
        line?.append(failed);
      }
      return;
    }
    const seen = target?.closest<HTMLButtonElement>("[data-runtime-expired-seen]");
    if (seen) {
      const line = seen.closest<HTMLElement>("[data-runtime-row]");
      seen.disabled = true;
      line?.querySelector("[data-runtime-failed]")?.remove();
      try {
        const result = await request("/api/runtime/expired/seen", {
          method: "POST",
          body: { through: seen.dataset.runtimeExpiredSeen! },
          fallback: globalThis.t.text("workbench.runtime-panel.decide-failed"),
        }) as { applied?: boolean } | undefined;
        if (result?.applied === false) {
          if (!(await load(true))) {
            seen.disabled = false;
            const failed = document.createElement("small");
            failed.className = "runtime-failed";
            failed.setAttribute("role", "alert");
            failed.dataset.runtimeFailed = "";
            failed.textContent = globalThis.t.text("workbench.runtime-panel.decide-failed");
            line?.append(failed);
          }
          return;
        }
        if (view) {
          expiredUpdated = false;
          view = { ...view, expired: { ...view.expired, count: 0, sources: [] } };
          paint();
        }
      } catch (error) {
        if ((error as { status?: number } | null)?.status === 409) {
          if (await load(true)) return;
        }
        seen.disabled = false;
        const failed = document.createElement("small");
        failed.className = "runtime-failed";
        failed.setAttribute("role", "alert");
        failed.dataset.runtimeFailed = "";
        request.show(failed, error, globalThis.t.text("workbench.runtime-panel.decide-failed"));
        line?.append(failed);
      }
    }
  });
  window.addEventListener("pagehide", stopStream);
  window.addEventListener("pageshow", event => { if (event.persisted && view?.updating) void load(); });
  void load();
}

export {};
