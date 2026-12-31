import { EXTERNAL_SESSION_SURFACE } from "@molis-ai/molis-work-contracts/services/sessions";
import type { AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import { escapeHtml, renderButton, renderStatusMark } from "@molis-ai/molis-work-plugin-sdk/ui";
import { el, keyed } from "./stage.js";
import type { Api, Host, Put, ReadText, Session, View } from "./types.js";

type Delegated = NonNullable<View["delegated"]>[number];
type ToolPart = Delegated & { by: { title: string; tool: NonNullable<NonNullable<Delegated["by"]>["tool"]> } };

/** A part another AI tool on this computer does: it is seen in that tool's session, as no conversation here is it. */
export const inTool = (part: Delegated): part is ToolPart => part.by?.tool !== undefined;

const OPEN: ReadonlySet<string> = new Set(["queued", "running", "waiting-review"]);

/** What the row says of one that is not over: what it is at, and what it waits for. */
function drawPart({ title, state, by: { title: tool, tool: { behind, session_key } } }: ToolPart, say: ReadText): string {
  const queued = state === "queued", asks = state === "waiting-review";
  const label = say(queued ? "workbench.assistant-tool.queued" : asks ? "workbench.assistant-tool.asks" : "workbench.assistant-tool.running", { tool });
  const actions = [session_key && !queued ? renderButton({ label: say("workbench.assistant-tool.open", { tool }), size: "sm", variant: "ghost", attrs: { "data-tool-open": "" } }) : "",
    renderButton({ label: say(queued ? "workbench.assistant-tool.withdraw" : "workbench.assistant-tool.stop"), size: "sm", variant: "ghost", attrs: { "data-tool-stop": "" } })].join("");
  return `${renderStatusMark({ label, tone: queued ? "quiet" : asks ? "attention" : "progress", plain: true, ...(queued || asks ? {} : { state: "running" as const }) })}
    <p class="assistant-card-hint">${escapeHtml(queued && behind ? say("workbench.assistant-tool.behind", { who: behind, tool }) : title)}</p>
    <div class="assistant-card-actions">${actions}</div>`;
}

/** At the end of the conversation, each part a tool has that is not over: where to look at it, and the way to end it. */
export function toolParts({ session, api, host, readText, adoptView, showWorkError, removed }: { session: Session; api: Api; host: Host; readText: ReadText;
  adoptView(id: string, view: View): boolean; showWorkError(id: string, error: unknown): void; removed(card: HTMLElement): void }) {
  const stop = async (work: AssistantWork, part: ToolPart, card: HTMLElement) => {
    if (card.ariaBusy === "true") return;
    card.ariaBusy = "true";
    try {
      const view = await api<View>(`/works/${encodeURIComponent(work.work_id)}/tools/${encodeURIComponent(part.work_id)}/stop`, "POST", {});
      if (part.state !== "queued") host.showToast?.(readText("workbench.assistant-tool.stopped"));
      if (session.curId === work.work_id) adoptView(work.work_id, view);
    } catch (error) { showWorkError(work.work_id, error); } finally { card.ariaBusy = "false"; }
  };
  return (parent: HTMLElement, work: AssistantWork | null, put: Put): void => {
    const open = work ? (session.view?.delegated ?? []).filter(inTool).filter(({ state }) => OPEN.has(state)) : [];
    for (const card of [...parent.children] as HTMLElement[]) if (card.dataset.toolPart && !open.some(({ work_id }) => work_id === card.dataset.toolPart)) removed(card);
    for (const part of open) {
      const card = keyed(parent, "data-tool-part", part.work_id, () => el("div", "assistant-card")), html = drawPart(part, readText);
      if (card.dataset.drawn !== html) { card.dataset.drawn = html; card.innerHTML = html; }
      card.onclick = event => {
        const pressed = (event.target as Element).closest<HTMLElement>("[data-tool-open],[data-tool-stop]"), key = part.by.tool.session_key;
        if (pressed?.hasAttribute("data-tool-stop")) void stop(work!, part, card);
        else if (pressed && key) host.openItem?.(EXTERNAL_SESSION_SURFACE, key, part.title);
      };
      put(card);
    }
  };
}
