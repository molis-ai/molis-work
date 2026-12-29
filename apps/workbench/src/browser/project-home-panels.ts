import type { OverviewReadResult } from "@molis-ai/molis-work-contracts/platform/plugin";
import type { SurfaceHomeStart, SurfaceInstallationRef } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { ToastOptions } from "./shell/ports.js";
import type { SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { icon, t } from "@molis-ai/molis-work-plugin-sdk/ui";
import { homeNamedWord, homeWord, type HomeControl } from "./project-home-render.js";
import type { subscribeShellEvents } from "./shell-event-stream.js";

// ---- personal space first-run card (decision 63 ③ / UXP-09) ------------------------------------------------------------------------

const FIRST_RUN_ENDED = "molis-work:first-run-ended";
let firstRunEnded = false;

interface OnDemandHelpQueue {
  syncTips?: () => void;
  dismissTip?: (tip: HTMLElement, options?: { persist?: boolean; notify?: boolean }) => void;
}
const helpQueue = () => (globalThis as { molisOnDemandHelp?: OnDemandHelpQueue }).molisOnDemandHelp;

export function bindFirstRun(root: HTMLElement, changed: () => void): () => void {
  const card = root.querySelector<HTMLElement>("[data-first-run]");
  if (!card) return () => {};
  if (firstRunEnded) { card.remove(); return () => {}; }
  helpQueue()?.syncTips?.();
  const later = card.querySelector<HTMLButtonElement>("[data-first-run-later]")!, problem = card.querySelector<HTMLElement>("[data-first-run-error]")!;
  later.addEventListener("click", () => void window.molisBusy!(later, async () => {
    problem.hidden = true;
    try {
      await molisWorkRequest("/api/onboarding/dismiss", { body: { kind: "first_run" } });
      firstRunEnded = true;
      helpQueue()?.dismissTip?.(card, { persist: false, notify: false });
      for (const held of document.querySelectorAll<HTMLElement>("[data-first-run-after]")) held.hidden = false;
      document.dispatchEvent(new CustomEvent(FIRST_RUN_ENDED));
    } catch (error) {
      molisWorkRequest.show(problem, error);
      problem.hidden = false;
    }
  }));
  const away = () => {
    const held = card.contains(document.activeElement);
    card.remove();
    changed();
    if (held) root.querySelector<HTMLElement>("[data-jot-text]")?.focus({ preventScroll: true });
  };
  document.addEventListener(FIRST_RUN_ENDED, away, { once: true });
  return () => document.removeEventListener(FIRST_RUN_ENDED, away);
}

// ---- cross-space personal tasks overview (总规范 §5.9 第 132 条) -------------------------------------------------------------------

export function bindPersonalTasks(root: HTMLElement): () => void {
  const panel = root.querySelector<HTMLDetailsElement>("[data-personal-tasks]");
  const body = panel?.querySelector<HTMLElement>("[data-personal-tasks-body]");
  if (!panel || !body) return () => {};
  let read: AbortController | undefined;
  let stream: ReturnType<typeof subscribeShellEvents> | undefined;
  const stopStream = () => { stream?.close(); stream = undefined; };
  const request = globalThis.molisWorkRequest;
  const status = (key: string) => {
    const line = document.createElement("p");
    line.setAttribute("role", "status");
    line.textContent = t.text(key);
    return line;
  };
  const pluginNames = () => {
    const parse = (selector: string, fallback: string) => { try { return JSON.parse(document.querySelector(selector)?.textContent || fallback); } catch { return JSON.parse(fallback); } };
    const directory: { id: string }[] = parse("script[data-plugin-directory]", "[]"), titles: Record<string, string> = parse("#workbench-plugin-titles", "{}");
    return new Map(directory.flatMap(entry => typeof titles[entry.id] === "string" ? [[entry.id, titles[entry.id]!] as const] : []));
  };

  const overview = async (signal: AbortSignal, names: Map<string, string>) => {
    const groups = new Map<string, HTMLUListElement>(), more = document.createElement("button");
    more.type = "button";
    let incomplete = false, reading = false, changed = false;
    const showError = (error: unknown) => { if (!signal.aborted) request.show(body, error); };

    const load = async (cursor: string | null) => {
      // A background refresh can finish before its "updating" page arrives. Listen before every read,
      // including pagination. A change invalidates the old cursor as well as that page.
      if (reading) { changed = true; return; }
      reading = true;
      let result: OverviewReadResult;
      try {
        stream ??= globalThis.molisWorkSubscribeShellEvents!({
          frame(frame) {
            if (signal.aborted || !panel.open) return;
            if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "overview")) void load(null).catch(showError);
          },
        });
        do {
          changed = false;
          result = await request<OverviewReadResult>("/api/runtime/overview/read", { method: "POST", body: { kinds: ["task"], cursor }, signal });
          signal.throwIfAborted();
          if (changed) cursor = null;
        } while (changed);
      } catch (error) {
        if (!signal.aborted) stopStream();
        throw error;
      } finally {
        reading = false;
      }
      if (cursor === null) { groups.clear(); incomplete = false; }
      for (const row of result.items) {
        if (typeof row.fields.title !== "string" || !names.has(row.partition_id)) { incomplete = true; continue; }
        let list = groups.get(row.plugin_id);
        if (!list) groups.set(row.plugin_id, list = document.createElement("ul"));
        const link = document.createElement("a"), item = document.createElement("li");
        const url = new URL("/projects/" + encodeURIComponent(row.partition_id) + "/", location.origin);
        url.searchParams.set("openPlugin", row.plugin_id); url.searchParams.set("openItem", row.row_id);
        link.href = url.pathname + url.search;
        link.textContent = names.get(row.partition_id) + " · " + row.fields.title;
        item.append(link); list.append(item);
      }
      incomplete ||= Boolean(result.incomplete);
      const next = result.next_cursor;
      more.disabled = false;
      body.replaceChildren();
      const titles = groups.size ? pluginNames() : undefined;
      for (const [plugin, list] of groups) {
        const section = document.createElement("section"), heading = document.createElement("h3");
        heading.textContent = titles?.get(plugin) ?? t.text("workbench.personal-tasks.another-plugin");
        section.append(heading, list); body.append(section);
      }
      if (result.updating) { body.append(status("workbench.home.refreshing")); return; }
      stopStream();
      if (incomplete) body.append(status("workbench.personal-tasks.incomplete"));
      else if (!groups.size && next === null) body.textContent = t.text("workbench.personal-tasks.empty");
      if (next === null) return;
      more.textContent = t.text("workbench.personal-tasks.load-more");
      body.append(more);
      more.onclick = async () => {
        more.disabled = true;
        try { await load(next); }
        catch (error) {
          if (signal.aborted) return;
          more.disabled = false;
          const failure = document.createElement("p"); failure.setAttribute("role", "status"); body.append(failure);
          request.show(failure, error);
        }
      };
    };
    await load(null);
  };

  const draw = async () => {
    stopStream(); read?.abort(); body.replaceChildren();
    if (!panel.open) return;
    const { signal } = (read = new AbortController());
    try {
      const { projects } = await request<{ projects: { project_id: string; display_name: string }[] }>("/api/settings/project-plugins", { signal });
      signal.throwIfAborted();
      await overview(signal, new Map(projects.map(place => [place.project_id, place.display_name])));
    } catch (error) { if (!signal.aborted) request.show(body, error); }
  };
  panel.addEventListener("toggle", draw);
  if (panel.open) void draw();
  return () => { stopStream(); read?.abort(); panel.removeEventListener("toggle", draw); };
}

// ---- plugin rail start entries (specs/screen-polish §八之二) -----------------------------------------------------------------------

interface StartHost {
  root: HTMLElement;
  read<Output>(suffix: string, body: unknown, signal?: AbortSignal): Promise<Output>;
  navigationFrom(): (result: unknown) => boolean;
  receipt(message: string, options?: Pick<ToastOptions, "action" | "duration">): void;
  close(): void;
}
type StartStage = { kind: "stage"; owner_plugin_id: string; installation: SurfaceInstallationRef };
type StartResult = StartStage | { kind: "invoked"; stage?: StartStage; retry_open?: HomeControl["target"] };
type StartEntry = { owner_plugin_id: string; target: SurfaceHomeStart };
const sameInstallation = (a: SurfaceInstallationRef, b: SurfaceInstallationRef) =>
  a.scope === b.scope && a.install_id === b.install_id && a.installation_generation === b.installation_generation && a.manifest_digest === b.manifest_digest;

export function mountStartEntries(host: StartHost) {
  const root = host.root, controls = new Map<string, StartEntry>();
  const project = root.ownerDocument.body.dataset.projectId;
  const current = () => project && root.isConnected && root.ownerDocument.body.dataset.projectId === project;
  let reading = 0, clicking: AbortController | null = null;
  const clear = () => {
    root.querySelectorAll("[data-rail-start]").forEach(node => {
      node.closest<HTMLElement>(".plugin-rail-tile")?.style.removeProperty("--rail-starts");
      node.remove();
    });
    controls.clear();
  };
  const release = (result: SurfaceHomeDisplay) => {
    const text = result.surface_text?.map(item => item.ref);
    if (text?.length) void host.read("", { release_text: text }).catch(() => undefined);
  };
  const draw = (result: SurfaceHomeDisplay) => {
    clear();
    for (const group of result.groups) {
      const owner = group.owner_plugin_id, starts = group.kind === "plugin" && group.state === "ok" ? group.plugin_card?.start : undefined;
      if (!owner || !starts?.length) continue;
      const ops = root.querySelector<HTMLElement>('.plugin-rail-tile[data-plugin-tile="' + CSS.escape(owner) + '"]:not(.is-available) > .plugin-rail-ops');
      if (!ops) continue;
      const name = result.display.owners[owner]?.name ?? "";
      ops.closest<HTMLElement>(".plugin-rail-tile")?.style.setProperty("--rail-starts", String(starts.length));
      starts.forEach((target, index) => {
        const key = owner + ":start:" + index;
        controls.set(key, { owner_plugin_id: owner, target });
        const button = Object.assign(document.createElement("button"), { type: "button", tabIndex: -1, title: homeWord("workbench.home.start-new"),
          className: "mw-btn mw-btn--secondary mw-btn--sm mw-btn--icon mw-btn--icon-only rail-start", innerHTML: icon("edit") });
        button.dataset.railStart = key;
        button.setAttribute("aria-label", homeNamedWord("workbench.home.start-new-in", name));
        ops.prepend(button);
      });
    }
  };
  async function open() {
    const request = ++reading;
    try {
      const result = await host.read<SurfaceHomeDisplay>("", {});
      release(result);
      if (reading !== request || root.hidden) return;
      draw(result);
    } catch { /* The start page is whole without them: the entries are an addition to each row. */ }
  }
  function close() { reading++; clear(); }
  // The result refers to what the start actually created. Opening it reads that object again, never the start action.
  function offer(control: HomeControl) {
    host.receipt(homeWord("workbench.home.open-failed"), {
      duration: "long", action: { label: homeWord("workbench.home.open-result"), onClick: () => void run(control) },
    });
  }
  async function run(control: HomeControl) {
    const { owner_plugin_id, target } = control;
    if (clicking || !current() || (target.kind !== "invoke" && target.kind !== "form" && target.kind !== "open_result")) return;
    const retry = target.kind === "open_result", navigate = host.navigationFrom(), request = clicking = new AbortController();
    const open = (stage: StartStage) => stage.owner_plugin_id === owner_plugin_id && sameInstallation(target.installation, stage.installation) && navigate(stage);
    if (!retry) host.close();
    try {
      const result = await host.read<StartResult>("/click", control, request.signal);
      if (!current()) return;
      if (result.kind === "stage" && open(result)) return;
      if (retry) { offer(control); return; }
      if (result.kind !== "invoked") { host.receipt(homeWord("workbench.home.navigation-failed")); return; }
      if (result.stage && open(result.stage)) return;
      const next = result.retry_open;
      if (next?.kind === "open_result" && sameInstallation(target.installation, next.installation)) offer({ owner_plugin_id, target: next });
      else host.receipt(homeWord("workbench.home.created"));
    } catch {
      if (current()) {
        if (retry) offer(control);
        else host.receipt(homeWord("workbench.home.navigation-failed"));
      }
    } finally { if (clicking === request) clicking = null; }
  }
  root.addEventListener("click", event => {
    const button = event.target instanceof Element ? event.target.closest<HTMLElement>("[data-rail-start]") : null;
    if (!button) return;
    event.stopPropagation();
    const start = controls.get(button.dataset.railStart ?? "");
    if (start) void run(start);
  });
  return { open, close };
}
