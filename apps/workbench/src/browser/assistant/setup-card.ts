import type { ArrangementProposal } from "@molis-ai/molis-work-contracts/services/arrangement";
import type { BlueprintAdoptionApplyResult, BlueprintAdoptionPreviewResult, BlueprintPreviewPart } from "@molis-ai/molis-work-contracts/services/blueprints";
import { escapeHtml as esc, renderButton, renderCheckbox } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Api, ReadText, Session } from "./types.js";
import { atRest } from "./work-objects.js";

const SAVE = "arrangement.proposal.save";
interface Open { id: string; proposal: ArrangementProposal }
interface Options { thread: HTMLElement; session: Session; readText: ReadText; signal: AbortSignal; api: Api; reload(): Promise<void>; poll(): void }
type TextRef = { literal: string } | { key: string; owner?: string };

const scenes = (project: string) => "/projects/" + encodeURIComponent(project) + "/api/blueprints/";
const words = (ref: TextRef | undefined) => !ref ? "" : "literal" in ref ? ref.literal : globalThis.say.text({ owner: "workbench", ...ref } as Parameters<typeof globalThis.say.text>[0]);
const possible = (part: BlueprintPreviewPart) => part.decision !== "skip" && part.decision !== "needs_install";
const sameProposal = (a: Open, b: Open) => a.id === b.id && JSON.stringify(a.proposal) === JSON.stringify(b.proposal);

/**
 * The setup a conversation proposed for the project it is in, at the end of that conversation: what it would open and set up, each part the
 * person can leave out, and their own press to take it. Preview, adoption and undo are the scene's (`system.blueprints`) and the round's own
 * (`/api/onboarding/context`), exactly as the page that makes a new project uses them; nothing here opens anything by itself.
 */
export function createSetupCard({ thread, session, readText, signal, api, reload, poll }: Options) {
  let open: Open | null = null, preview: BlueprintAdoptionPreviewResult | null = null, left = new Set<string>(), aside: Open | null = null;
  let state: "idle" | "adopting" | "done" | "undoing" | "undone" = "idle", adopted: { adoption_id: string; project: string; title: string } | null = null, problem = "", seq = 0, drawn = "";
  const node = document.createElement("section");
  node.className = "assistant-setup"; node.dataset.assistantSetup = ""; node.hidden = true;

  /** The project of the conversation in front, when it is this page's own. */
  const project = () => { const view = session.view; return view && view.work.work_id === session.curId && session.project && view.work.scope.project_id === session.project.id ? session.project.id : null; };
  /** How many proposals this conversation has saved: it shows the card of the space only if it proposed one, and looks again when it proposes another. */
  const proposed = () => (session.view?.rounds ?? []).reduce((count, round) => count + round.activity.filter(item => item.capability_id === SAVE && item.state === "completed").length, 0);

  const row = (part: BlueprintPreviewPart) => {
    const kind = part.proposal.kind, own = kind === "plugin" ? part.proposal.name : kind === "role" ? part.proposal.template.title : undefined;
    const name = words((part.title ?? own) as TextRef | undefined) || part.part_id;
    const what = !possible(part) ? "workbench.assistant-setup.part-missing"
      : kind === "plugin" ? "put_away" in part.proposal ? "workbench.assistant-setup.part-away" : part.decision === "reuse" ? "workbench.assistant-setup.part-kept" : "workbench.assistant-setup.part-open"
        : kind === "role" ? "workbench.assistant-setup.part-role" : "workbench.assistant-setup.part-set";
    const tick = renderCheckbox({ value: part.part_id, checked: possible(part) && !left.has(part.part_id), disabled: !possible(part) || state !== "idle", attrs: { "data-setup-part": part.part_id, "aria-label": name } });
    return `<li class="assistant-setup__part"${possible(part) ? "" : " data-missing"}><label>${tick}<b>${esc(name)}</b><span>${esc(readText(what))}</span></label></li>`;
  };

  function paint() {
    const show = state === "done" || state === "undoing" || state === "undone" ? !!adopted : !!open && !(aside && sameProposal(aside, open));
    let html = "";
    if (show && (state === "done" || state === "undoing" || state === "undone")) {
      html = `<p class="assistant-setup__done" role="status">${esc(readText(state === "undone" ? "workbench.assistant-setup.undone" : "workbench.assistant-setup.done", { title: adopted!.title }))}</p>`
        + (state === "undone" ? "" : renderButton({ variant: "ghost", label: readText("common.control.undo"), loading: state === "undoing", attrs: { "data-setup-act": "undo" } }));
    } else if (show) {
      const { proposal } = open!, chosen = preview ? preview.parts.filter(part => possible(part) && !left.has(part.part_id)).length : 0;
      html = `<h3 class="assistant-setup__title">${esc(proposal.title)}</h3><p class="assistant-setup__why">${esc(proposal.understanding)}</p>`
        + (preview ? `<ul class="assistant-setup__parts" aria-label="${esc(readText("workbench.assistant-setup.parts"))}">${preview.parts.map(row).join("")}</ul>` : problem ? "" : `<p class="assistant-setup__wait" role="status">${esc(readText("workbench.assistant-setup.reading"))}</p>`)
        + (proposal.gaps.length ? `<p class="assistant-setup__gaps">${esc(readText("workbench.assistant-setup.gaps", { list: globalThis.format.list.text(proposal.gaps) }))}</p>` : "")
        + (problem ? `<p class="assistant-setup__problem" role="alert">${esc(problem)}</p>` : "")
        + `<div class="assistant-setup__acts">${renderButton({ variant: "primary", label: readText("workbench.assistant-setup.adopt"), key: "↵", disabled: !preview || !chosen, loading: state === "adopting", attrs: { "data-setup-act": "adopt" } })}`
        + `${renderButton({ variant: "ghost", label: readText("workbench.assistant-setup.later"), disabled: state !== "idle", attrs: { "data-setup-act": "later" } })}</div>`;
    }
    node.hidden = !html;
    if (html !== drawn) { drawn = html; node.innerHTML = html; }
    // An open proposal stands after everything the conversation has said: it is its latest word on the space. Once taken it stays where
    // it was taken, and what is said afterwards goes under it.
    const settled = state === "done" || state === "undoing" || state === "undone";
    if (html && (!node.isConnected || (!settled && thread.lastElementChild !== node))) thread.append(node); else if (!html && node.isConnected) node.remove();
  }

  async function look() {
    const here = project(), mine = ++seq;
    if (!here || !proposed()) { if (state === "idle") { open = null; preview = null; } paint(); return; }
    if (state !== "idle" && state !== "undone") { paint(); return; }
    try {
      const found = (await molisWorkRequest<{ open: Open | null }>("/api/onboarding/context?proposal=1&project=" + encodeURIComponent(here), { signal })).open;
      if (mine !== seq) return;
      if (!found) { if (state === "idle") { open = null; preview = null; } paint(); return; }
      if (open && sameProposal(open, found) && preview && state === "idle") { paint(); return; }
      open = found; preview = null; left = new Set(); state = "idle"; adopted = null; problem = ""; paint();
      const { source } = found.proposal;
      const part_ids = source.kind === "draft" ? (await molisWorkRequest<{ draft: { blueprint: { parts: { part_id: string }[] } } }>(scenes(here) + "draft?id=" + encodeURIComponent(source.draft_id), { signal })).draft.blueprint.parts.map(part => part.part_id) : [];
      const read = await molisWorkRequest<BlueprintAdoptionPreviewResult>(scenes(here) + "preview", { body: { source, target: { kind: "current_project" }, part_ids }, signal });
      if (mine !== seq) return;
      preview = read; paint();
    } catch (error) { if (mine === seq && !signal.aborted) { problem = molisWorkRequest.text(error); paint(); } }
  }

  async function adopt() {
    const here = project();
    if (!here || !open || !preview || state !== "idle") return;
    const taken = open, part_ids = preview.parts.filter(part => possible(part) && !left.has(part.part_id)).map(part => part.part_id);
    state = "adopting"; problem = ""; paint();
    try {
      const applied = await molisWorkRequest<BlueprintAdoptionApplyResult>(scenes(here) + "apply", { body: { preview_id: preview.preview_id, part_ids, request_id: taken.id + ":adopt" }, signal });
      await molisWorkRequest("/api/onboarding/context/" + encodeURIComponent(taken.id) + "/adopt", { body: { adoption_id: applied.adoption_id }, signal });
      adopted = { adoption_id: applied.adoption_id, project: here, title: taken.proposal.title }; state = "done"; open = null; preview = null;
      // What the project has open changed: the pages that list it read again.
      window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: session.curId, capability_id: "blueprints.adoption.apply" } }));
      // Taking the setup is the go-ahead for what they asked at the start: the press says so in its own words, as 「接着做」 does.
      const view = session.view, run = view?.rounds.at(-1)?.run_id;
      if (view && view.work.work_id === session.curId && atRest(view)) {
        void api("/send", "POST", { work_id: session.curId, request_id: crypto.randomUUID(), written_by: "page", ...(run ? { goes_on_run: run } : {}), text: readText("workbench.assistant-setup.go-on") })
          .then(reload).then(poll, () => { /* The setup stands; they can say it themselves. */ });
      }
    } catch (error) {
      // The preview is short-lived and the space may have moved on: read both again beside what went wrong.
      state = "idle"; problem = molisWorkRequest.text(error); preview = null; open = null; paint(); await look(); problem ||= molisWorkRequest.text(error);
    }
    paint();
  }

  async function undo() {
    if (!adopted || state !== "done") return;
    state = "undoing"; problem = ""; paint();
    try {
      await molisWorkRequest(scenes(adopted.project) + "revert", { body: { adoption_id: adopted.adoption_id, request_id: adopted.adoption_id + ":revert" }, signal });
      state = "undone";
      window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id: session.curId, capability_id: "blueprints.adoption.revert" } }));
    } catch (error) { state = "done"; problem = molisWorkRequest.text(error); }
    paint();
  }

  node.addEventListener("click", event => {
    const act = (event.target as Element).closest<HTMLElement>("[data-setup-act]")?.dataset.setupAct;
    if (act === "adopt") void adopt(); else if (act === "undo") void undo(); else if (act === "later" && open) { aside = open; paint(); }
  }, { signal });
  node.addEventListener("change", event => {
    const part = (event.target as HTMLElement).closest<HTMLInputElement>("[data-setup-part]");
    if (!part) return;
    if (part.checked) left.delete(part.dataset.setupPart!); else left.add(part.dataset.setupPart!);
    paint();
  }, { signal });

  let seen = "";
  /** Called whenever the conversation is drawn: looks when another conversation came to the front or this one proposed again. */
  const sync = () => {
    const now = (session.curId ?? "") + ":" + (project() ?? "") + ":" + proposed();
    if (now === seen) { paint(); return; }
    if (now.split(":")[0] !== seen.split(":")[0]) { open = null; preview = null; adopted = null; state = "idle"; problem = ""; aside = null; }
    seen = now; void look();
  };
  return { sync };
}
