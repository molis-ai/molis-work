import { ASSISTANT_WENT_ON_EVENT } from "@molis-ai/molis-work-contracts/platform/dom-events";
import { sceneIdOf } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { ArrangementProposal } from "@molis-ai/molis-work-contracts/services/arrangement";
import type { BlueprintAdoptionApplyResult, BlueprintAdoptionPreviewResult, BlueprintAdoptionUndoResult, BlueprintApplyStep, BlueprintDraftResult, BlueprintLibraryResult, BlueprintPreviewPart, UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { escapeHtml as esc, renderButton, renderCheckbox } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { Api, ReadText, Session, View } from "./types.js";
import type { Journey } from "../onboarding/state.js";
import { SCENE_WORD, unfinishedSceneStep } from "../scene-onboarding.js";
import { skillStateText } from "../skill-client.js";
import { setText, workApiPath } from "./stage.js";
import { canContinue } from "./work-objects.js";

const SAVE = "arrangement.proposal.save";
interface Open { id: string; proposal: ArrangementProposal }
interface Adoption {
  work_id: string; project: string; title: string; proposal: string; offers: number;
  state: "adopting" | "done" | "undoing" | "retry-undo" | "undone"; adoption_id?: string;
  names: Map<string, string>; notes?: string[]; undoError?: unknown;
}
interface Options { thread: HTMLElement; session: Session; readText: ReadText; signal: AbortSignal; api: Api; inPartition(id: string, path: string): string }

const scenes = (project: string) => "/projects/" + encodeURIComponent(project) + "/api/blueprints/";
const possible = (part: BlueprintPreviewPart) => part.decision !== "skip" && part.decision !== "needs_install";
const sameProposal = (a: Open, b: Open) => a.id === b.id && JSON.stringify(a.proposal) === JSON.stringify(b.proposal);

/**
 * The setup a conversation proposed for the project it is in, at the end of that conversation: what it would open and set up, each part the
 * person can leave out, and their own press to take it. Preview, adoption and undo are the scene's (`system.blueprints`) and the round's own
 * (`/api/onboarding/context`), exactly as the page that makes a new project uses them; nothing here opens anything by itself.
 */
export function createSetupCard({ thread, session, readText, signal, api, inPartition }: Options) {
  let open: Open | null = null, preview: BlueprintAdoptionPreviewResult | null = null, left = new Set<string>(), aside: Open | null = null;
  // The thread element is shared. Keep only the pending operation or its undo receipt with the work that owns it.
  const receipts = new Map<string, Adoption>();
  let previous: string | null = null, space: string | null = null, offers = 0;
  let adopted: Adoption | undefined, problem = "", problemError: unknown = null, seq = 0;
  const node = document.createElement("section");
  node.className = "assistant-setup"; node.dataset.assistantSetup = ""; node.hidden = true;

  /** The project of the conversation in front, when it is this page's own. */
  const project = () => { const view = session.view; return view && view.work.work_id === session.curId && session.project && view.work.scope.project_id === session.project.id ? session.project.id : null; };
  /** How many proposals this conversation has saved: it shows the card of the space only if it proposed one, and looks again when it proposes another. */
  const proposed = () => (session.view?.rounds ?? []).reduce((count, round) => count + round.activity.filter(item => item.capability_id === SAVE && item.state === "completed").length, 0);

  const chosen = (part: BlueprintPreviewPart) => possible(part) && !left.has(part.part_id);
  const partName = ({ title, proposal, part_id }: BlueprintPreviewPart) => {
    const own = proposal.kind === "role" ? proposal.template.title : proposal.kind === "connection" ? proposal.purpose : proposal.name;
    const ref = title ?? own;
    return (ref && ("literal" in ref ? ref.literal : globalThis.say.text({ owner: "workbench", ...ref }))) || part_id;
  };
  const row = (part: BlueprintPreviewPart) => {
    const { proposal } = part, { kind } = proposal, name = partName(part);
    const what = part.decision === "skip" && part.reason === "owner_disabled" ? "workbench.scene.owner_disabled"
      : !possible(part) ? "workbench.assistant-setup.part-missing"
      : kind === "skill" ? skillStateText[proposal.state]
      : kind === "plugin" ? proposal.put_away ? "workbench.assistant-setup.part-away" : part.decision === "reuse" ? "workbench.assistant-setup.part-kept" : "workbench.assistant-setup.part-open"
      : part.decision === "needs_connection" ? "workbench.scene.needs_connection" : part.decision === "reuse" ? "workbench.scene.reuse"
      : kind === "role" ? "workbench.assistant-setup.part-role" : "workbench.assistant-setup.part-set";
    const tick = renderCheckbox({ value: part.part_id, checked: chosen(part), disabled: !possible(part) || !!adopted, attrs: { "data-setup-part": part.part_id } });
    return `<li class="assistant-setup__part"${possible(part) ? "" : " data-missing"}><label>${tick}<b>${esc(name)}</b><span>${esc(readText(what))}</span></label></li>`;
  };

  const continuesTask = () => session.view && canContinue(session.view);
  const adoptLabel = () => readText(continuesTask() ? "workbench.assistant-setup.adopt" : "workbench.arrange.plan.go");
  function paint() {
    const state = adopted?.state ?? "idle";
    let html = "";
    if (adopted?.adoption_id) {
      const status = adopted.notes?.map(esc).join("<br>") || esc(readText(state === "undone" ? "workbench.assistant-setup.undone" : "workbench.assistant-setup.done", { title: adopted.title }));
      html = (adopted.undoError ? `<p class="assistant-setup__done" role="alert" data-setup-undo-error></p>` : `<p class="assistant-setup__done" role="status">${status}</p>`)
        + (state === "undone" ? "" : renderButton({ variant: "ghost", label: readText(state === "retry-undo" ? "common.control.retry" : "common.control.undo"), loading: state === "undoing", attrs: { "data-setup-act": "undo" } }));
    } else if (open && !(aside && sameProposal(aside, open))) {
      const { proposal } = open;
      html = `<h3 class="assistant-setup__title">${esc(proposal.title)}</h3><p class="assistant-setup__why">${esc(proposal.understanding)}</p>`
        + (preview ? `<ul class="assistant-setup__parts" aria-label="${esc(readText("workbench.assistant-setup.parts"))}">${preview.parts.map(row).join("")}</ul>` : (problem || problemError) ? "" : `<p class="assistant-setup__wait" role="status">${esc(readText("workbench.assistant-setup.reading"))}</p>`)
        + (proposal.gaps.length ? `<p class="assistant-setup__gaps">${esc(readText("workbench.assistant-setup.gaps", { list: globalThis.format.list.text(proposal.gaps) }))}</p>` : "")
        + (problemError ? `<p class="assistant-setup__problem" role="alert" data-setup-problem></p>` : problem ? `<p class="assistant-setup__problem" role="alert">${esc(problem)}</p>` : "")
        + `<div class="assistant-setup__acts">${renderButton({ variant: "primary", label: adoptLabel(), disabled: !preview?.parts.some(chosen), loading: state === "adopting", attrs: { "data-setup-act": "adopt" } })}`
        + `${renderButton({ variant: "ghost", label: readText("workbench.assistant-setup.later"), disabled: state !== "idle", attrs: { "data-setup-act": "later" } })}</div>`;
    }
    node.hidden = !html;
    node.innerHTML = html;
    if (adopted?.undoError) {
      const errEl = node.querySelector<HTMLElement>("[data-setup-undo-error]");
      if (errEl) molisWorkRequest.show(errEl, adopted.undoError);
    }
    if (problemError) {
      const errEl = node.querySelector<HTMLElement>("[data-setup-problem]");
      if (errEl) molisWorkRequest.show(errEl, problemError);
    }
    // The conversation places rounds before this card. Moving it past the compact task list on every update loses keyboard focus.
    if (!html) node.remove(); else if (!node.isConnected) thread.append(node);
  }

  async function look() {
    const here = project(), mine = ++seq;
    if (!here || !offers) { open = null; preview = null; paint(); return; }
    if (adopted && (adopted.state === "adopting" || adopted.state === "undoing" || adopted.offers >= offers)) { paint(); return; }
    try {
      const found = (await molisWorkRequest<{ open: Open | null }>("/api/onboarding/context?proposal=1&project=" + encodeURIComponent(here), { signal })).open;
      if (mine !== seq) return;
      // The project has one open proposal. Another conversation can read the same one while it is being taken.
      if (!found || [...receipts.values()].some(one => one.project === here && one.proposal === found.id)) {
        open = null; preview = null; paint(); return;
      }
      if (open && sameProposal(open, found) && preview) return;
      if (adopted) receipts.delete(adopted.work_id);
      adopted = undefined; open = found; preview = null; left = new Set(); problem = ""; problemError = null; paint();
      const { source } = found.proposal;
      const part_ids = source.kind === "draft"
        ? (await molisWorkRequest<Pick<BlueprintDraftResult, "draft">>(scenes(here) + "draft?id=" + encodeURIComponent(source.draft_id), { signal })).draft.blueprint.parts.map(part => part.part_id)
        : (await molisWorkRequest<BlueprintLibraryResult>(scenes(here) + "library", { signal })).packs
          .find(pack => pack.source.kind === source.kind && sceneIdOf(pack.source) === sceneIdOf(source))?.part_ids;
      if (mine !== seq) return;
      if (!part_ids) { problem = readText("workbench.blueprints.error.package-unavailable"); problemError = null; paint(); return; }
      const read = await molisWorkRequest<BlueprintAdoptionPreviewResult>(scenes(here) + "preview", { body: { source, target: { kind: "current_project" }, part_ids }, signal });
      if (mine !== seq) return;
      preview = read; paint();
    } catch (error) { if (mine === seq && !signal.aborted) { problem = ""; problemError = error; paint(); } }
  }

  function changed({ work_id }: Adoption, capability_id: string) {
    window.dispatchEvent(new CustomEvent("molis:assistant-effect", { detail: { work_id, capability_id } }));
  }

  // After a switch the page follows a different conversation. Check the original one's last round before continuing it.
  async function goOn(receipt: Adoption, run: string) {
    const { work_id, project: space } = receipt, path = workApiPath(work_id);
    const current = () => session.curId === work_id && project() === space ? session.view : null;
    const ready = (view: View) => view?.work.work_id === work_id && view.work.scope.project_id === space && view.rounds.at(-1)?.run_id === run && canContinue(view);
    // A cached view on switching back cannot override the read, nor the read a newer turn already visible.
    if (!current() && !ready(await api(path, "GET", undefined, inPartition(space, "/api/assistant" + path)))) return;
    const here = current();
    if (signal.aborted || receipts.get(work_id) !== receipt || receipt.state !== "done" || (here && !ready(here))) return;
    await api("/send", "POST", { work_id, request_id: crypto.randomUUID(), written_by: "page", goes_on_run: run, only_if_last: true, text: readText("workbench.assistant-setup.go-on") },
      inPartition(space, "/api/assistant/send"));
    if (!signal.aborted) window.dispatchEvent(new CustomEvent(ASSISTANT_WENT_ON_EVENT, { detail: { work_id } }));
  }

  function stepNotes(receipt: Adoption, steps: (BlueprintApplyStep | UndoStep)[]) {
    return steps.flatMap(step => {
      const name = receipt.names.get(step.part_id);
      const reason = step.state === "skipped" ? step.reason : step.state === "applied" ? step.current : step.state;
      if (!name || !reason || reason === "restored" || reason === "detached") return [];
      return [name + " · " + readText(SCENE_WORD[reason])];
    });
  }

  async function adopt() {
    const here = project(), work_id = session.curId, run = session.view?.rounds.at(-1)?.run_id;
    if (!here || !work_id || !run || !open || !preview || adopted) return;
    const resume = continuesTask(), taken = open, names = new Map(preview.parts.filter(chosen).map(part => [part.part_id, partName(part)]));
    if (!names.size) return;
    const receipt: Adoption = { work_id, project: here, title: taken.proposal.title, proposal: taken.id, offers, names, state: "adopting" };
    receipts.set(work_id, receipt); adopted = receipt; ++seq; problem = ""; problemError = null; paint();
    try {
      const applied = await molisWorkRequest<BlueprintAdoptionApplyResult>(scenes(here) + "apply", { body: { preview_id: preview.preview_id, part_ids: [...names.keys()], request_id: taken.id + ":adopt" }, signal });
      const journey = await molisWorkRequest<Journey>("/api/onboarding/context/" + encodeURIComponent(taken.id) + "/adopt", { body: { adoption_id: applied.adoption_id }, signal });
      if (signal.aborted) return;
      receipt.adoption_id = applied.adoption_id; receipt.state = "done";
      receipt.notes = stepNotes(receipt, applied.steps);
      if (journey.phase !== "complete") receipt.notes.unshift(journey.error || readText("workbench.arrange.adopt.part-way"));
      if (adopted === receipt) { open = null; preview = null; paint(); }
      changed(receipt, "blueprints.adoption.apply");
      if (resume && journey.phase === "complete") void goOn(receipt, run).catch(() => { /* The setup stands; they can say it themselves. */ });
    } catch (error) {
      if (receipts.get(work_id) !== receipt || signal.aborted) return;
      receipts.delete(work_id);
      if (adopted !== receipt) return;
      // The preview is short-lived and the space may have moved on: read both again beside what went wrong.
      adopted = undefined; problem = ""; problemError = error; preview = null; open = null; paint(); await look();
      if (session.curId === work_id && project() === here) { if (!problem && !problemError) problemError = error; paint(); }
    }
  }

  async function undo() {
    const receipt = adopted;
    if (!receipt?.adoption_id || (receipt.state !== "done" && receipt.state !== "retry-undo")) return;
    receipt.state = "undoing"; receipt.undoError = undefined; paint();
    try {
      const { undo } = await molisWorkRequest<BlueprintAdoptionUndoResult>(scenes(receipt.project) + "revert", { body: { adoption_id: receipt.adoption_id, request_id: receipt.adoption_id + ":revert" }, signal });
      if (signal.aborted) return;
      receipt.notes = stepNotes(receipt, undo.steps);
      receipt.state = undo.steps.some(unfinishedSceneStep) ? "retry-undo" : "undone";
      changed(receipt, "blueprints.adoption.revert");
    } catch (error) {
      receipt.state = "retry-undo";
      receipt.notes = undefined;
      receipt.undoError = error;
    }
    if (receipt === adopted) paint();
  }

  node.addEventListener("click", event => {
    const act = (event.target as Element).closest<HTMLElement>("[data-setup-act]")?.dataset.setupAct;
    if (act === "adopt") void adopt(); else if (act === "undo") void undo(); else if (act === "later" && open) { aside = open; paint(); }
  }, { signal });
  node.addEventListener("change", event => {
    const part = (event.target as HTMLElement).closest<HTMLInputElement>("[data-setup-part]");
    if (!part || !preview || adopted) return;
    if (part.checked) left.delete(part.dataset.setupPart!); else left.add(part.dataset.setupPart!);
    node.querySelector<HTMLButtonElement>('[data-setup-act="adopt"]')!.disabled = !preview.parts.some(chosen);
  }, { signal });

  /** Called whenever the conversation is drawn: looks when another conversation came to the front or this one proposed again. */
  const sync = () => {
    const here = project(), count = proposed();
    if (previous !== session.curId || space !== here) {
      previous = session.curId; space = here;
      const receipt = previous && receipts.get(previous);
      adopted = receipt && receipt.project === here ? receipt : undefined;
      open = null; preview = null; problem = ""; aside = null; paint();
    } else {
      if (preview && !adopted && node.isConnected) {
        setText(node.querySelector('[data-setup-act="adopt"] [data-slot="button-label"]')!, adoptLabel());
      }
      if (offers === count) return;
    }
    offers = count; void look();
  };
  return { sync, forget: (id: string) => receipts.delete(id) };
}
