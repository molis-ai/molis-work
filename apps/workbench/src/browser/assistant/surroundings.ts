import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantWork, AssistantWorkSurroundings } from "@molis-ai/molis-work-contracts/services/assistant";
import type { createSideKit } from "./side-kit.js";
import type { el as element } from "./stage.js";
import type { Api } from "./types.js";

type Kit = Pick<ReturnType<typeof createSideKit>, "card" | "group" | "stack" | "paintBlock" | "keepFocus">;

export const createSurroundings = ({
  signal, el, card, group, stack, paintBlock, keepFocus, api, environmentBlock, toolsBlock,
}: Kit & { signal: AbortSignal; el: typeof element; api: Api; environmentBlock(): HTMLElement; toolsBlock(): HTMLElement }) => {
  let asked = "", held: {id: string; read: AssistantWorkSurroundings} | null = null, at = 0, asking = false, last: AssistantWork | null = null, generation = 0;
  const count = (text: string, value: number) => globalThis.t.text(text, { n: value });
  // R8: the panel initially shows the existing 30-row preview and offers every subsequent page.
  const pageQuery = "/surroundings?page_size=30";
  const CONNECTION = { connected: "workbench.assistant-side-context.connected", "needs-authorization": "workbench.assistant-side-context.needs-sign", failed: "workbench.assistant-side-context.connection-failed", disconnected: "workbench.assistant-side-context.disconnected", unchecked: "workbench.assistant-side-context.not-checked-yet", incomplete: "workbench.assistant-side-context.setup-not-finished", off: "workbench.assistant-side-context.switched-off" };
  const TOOLS = { callable: "workbench.assistant-side-context.tools-can-be-called", partial: "workbench.assistant-side-context.some-tools-can-be-called", blocked: "workbench.assistant-side-context.tools-cannot-be-called", "none-discovered": "workbench.assistant-side-context.no-tools-found-yet" };
  const paint = (work: AssistantWork | null, read: AssistantWorkSurroundings | null) => {
    const env = environmentBlock(), tools = toolsBlock();
    if (!env || !tools) return;
    const signature = JSON.stringify([typeof document !== "undefined" ? document.documentElement?.lang : "", work && work.work_id, read]);
    if (env.dataset.signature === signature) return;
    env.dataset.signature = signature;
    if (!work || !read) { paintBlock(env, "", "", null); paintBlock(tools, "", "", null); return; }
    const { environment, connections, tools: can } = read, carried = environment.executor;
    keepFocus(env, () => {
      const personal = environment.scope.project_id === PERSONAL_SPACE_PROJECT_ID;
      const rows = [card({ icon: !personal ? "folder" : "user", title: !personal ? environment.scope.title || globalThis.t.text("workbench.assistant-side-context.project") : globalThis.t.text("workbench.assistant-side-context.personal"),
        sub: !personal ? globalThis.t.text("workbench.assistant-side-context.project-scope-only-project-s-capabilities-files") : globalThis.t.text("workbench.assistant-side-context.personal-space-capabilities") })];
      if (carried && carried.workspace) rows.push(card({ icon: "folder", title: carried.workspace.name, sub: globalThis.t.text("workbench.assistant-side-context.directory") + " · " + carried.workspace.path, detail: carried.workspace.path }));
      else if (carried) rows.push(card({ icon: "folder", tone: carried.problem ? "attention" : "", title: globalThis.t.text("workbench.assistant-side-context.no-working-directory-yet"), sub: carried.problem || "", subTone: carried.problem ? "attention" : "" }));
      paintBlock(env, globalThis.t.text("workbench.assistant-side-context.where-runs"), "folder", stack(rows), "", false);
    });
    keepFocus(tools, () => {
      const box = el("div", "assistant-group-list");
      const linked = connections.map((one) => card({ icon: "link", tone: ["needs-authorization", "failed"].includes(one.state) ? "blocked" : one.state === "connected" ? "" : "attention", title: one.title,
        sub: [globalThis.t.text(CONNECTION[one.state] ? CONNECTION[one.state] : "common.text.unavailable"), one.account || "", one.state === "connected" ? globalThis.t.text(TOOLS[one.tools] ? TOOLS[one.tools] : "common.text.unavailable") : ""].filter(Boolean).join(" · "),
        subTone: ["needs-authorization", "failed"].includes(one.state) ? "blocked" : "" }));
      if (read.connections_problem) linked.push(card({ icon: "link", tone: "attention", title: globalThis.t.text("workbench.assistant-side-context.connections-can-t-be-read-right-now"), sub: read.connections_problem, subTone: "attention" }));
      if (linked.length) box.append(group(globalThis.t.text("workbench.assistant-side-context.connections"), stack(linked, work.work_id + ":tools:connections")));
      const callable = can.callable.map((one) => card({ icon: "zap", title: one.provider, sub: count("workbench.assistant-side-context.n-available", one.count) }));
      if (can.executor === "plugin") callable.unshift(card({ icon: "terminal", title: (work.executor.kind === "plugin" && work.executor.title) || globalThis.t.text("workbench.assistant-side-context.executor"), sub: can.callable.length || can.unavailable.items.length ? globalThis.t.text("workbench.assistant-side-context.its-own-file-command-tools-plus-mcp-tools") : globalThis.t.text("workbench.assistant-side-context.its-own-file-command-tools-mcp-tools-chosen") }));
      if (can.problem) callable.push(card({ icon: "zap", tone: "attention", title: globalThis.t.text("workbench.assistant-side-context.tools-can-t-be-read-right-now"), sub: can.problem, subTone: "attention" }));
      if (callable.length) box.append(group(globalThis.t.text("workbench.assistant-side-context.can-call"), stack(callable, work.work_id + ":tools:callable")));
      const blocked: HTMLElement[] = can.unavailable.items.map((one) => card({ icon: "zap", tone: "blocked", title: one.title, sub: one.provider + (one.reason ? " · " + one.reason : ""), subTone: "blocked" }));
      if (can.unavailable.next_cursor) {
        const more = el("button", "mw-btn mw-btn--ghost");
        more.type = "button";
        more.textContent = count("workbench.assistant-side-kit.show-n-more", can.unavailable.total! - can.unavailable.items.length);
        more.onclick = async () => {
          more.disabled = true;
          try {
            const next = await api<AssistantWorkSurroundings>("/works/" + encodeURIComponent(work.work_id) + pageQuery + "&cursor=" + encodeURIComponent(can.unavailable.next_cursor!));
            if (held?.read !== read || last?.work_id !== work.work_id) return;
            const page = next.tools.unavailable;
            held.read = { ...read, tools: { ...can, unavailable: { ...page, items: [...can.unavailable.items, ...page.items] } } };
            paint(work, held.read);
          } catch { more.textContent = globalThis.t.text("common.control.retry"); } finally { more.disabled = false; }
        };
        blocked.push(more);
      }
      if (blocked.length) box.append(group(globalThis.t.text("workbench.assistant-side-context.not-usable-now"), stack(blocked, work.work_id + ":tools:blocked")));
      const needs = connections.filter((one) => ["needs-authorization", "failed"].includes(one.state)).length, total = can.callable.reduce((sum, one) => sum + one.count, 0);
      paintBlock(tools, globalThis.t.text("workbench.assistant-side-context.connections-tools"), "link", box.children.length ? box : null, needs ? count("workbench.assistant-side-context.n-handle", needs) : total ? count("workbench.assistant-side-context.n-available", total) : "", needs > 0);
    });
  };
  const side = () => environmentBlock()?.parentElement;
  const surround = (work: AssistantWork | null) => {
    last = work;
    const key = work ? work.work_id + ":" + work.revision + ":" + work.state : "";
    if (!work) { ++generation; asked = ""; asking = false; held = null; paint(null, null); return; }
    if (key !== asked || (!asking && Date.now() - at > 15000 && side()?.checkVisibility())) {
      const mine = ++generation;
      if (key !== asked) held = null;
      asked = key; asking = true; at = Date.now();
      api<AssistantWorkSurroundings>("/works/" + encodeURIComponent(work.work_id) + pageQuery).then((read) => { if (generation === mine) { held = { id: work.work_id, read }; paint(work, read); } })
        .catch(() => { if (generation === mine) at -= 12000; }).finally(() => { if (generation === mine) asking = false; });
    }
    paint(work, held && held.id === work.work_id ? held.read : null);
  };
  if (typeof document !== "undefined") {
    document.addEventListener("focusin", (event) => { if (last && side()?.contains(event.target as Node)) surround(last); }, { signal });
  }
  return { paint: surround };
};
