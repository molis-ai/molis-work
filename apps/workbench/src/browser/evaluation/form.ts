import type {
  EvaluationMaterial, EvaluationRecordedCapability, EvaluationRoundDetail, EvaluationRoundView, EvaluationSampleDraft, EvaluationSampleInput,
  EvaluationSampleView,
} from "@molis-ai/molis-work-contracts/services/evaluation";
import type { AssistantRound, AssistantRoundsPage, AssistantWorkView } from "@molis-ai/molis-work-contracts/services/assistant";
import type { UiRequest } from "@molis-ai/molis-work-contracts/platform/ui";
import { icon, renderButton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { callEvaluation, esc, mark, number, readText, showFailure } from "./common.js";
import { openMenu } from "./menu.js";
import { openSide } from "./side.js";

/** Writing a question from nothing, from a reply of the Assistant (`project:work:run`), or a new version of one the person has. */
export type FormStart = { readonly mode: "write" } | { readonly mode: "from"; readonly draft: string } | { readonly mode: "edit"; readonly sample: EvaluationSampleView };

interface Draft {
  request: string;
  materials: EvaluationMaterial[];
  points: { requirement: string; forbidden: boolean }[];
  capabilities: EvaluationRecordedCapability[];
  missing: number;
  project_id: string | null;
  origin: EvaluationSampleInput["origin"];
}

const page = globalThis as typeof globalThis & { molisWorkRequest: UiRequest };
const PERSONAL = "personal";

/**
 * The round as the conversation has it: what the person sent, word for word (decision 91: the records may have masked part of it), the
 * materials by the names they had, and when. Its earlier rounds are read a page at a time; a round it no longer has is said, never made up.
 */
async function sentRound(project_id: string, work_id: string, run_id: string, signal?: AbortSignal): Promise<AssistantRound> {
  const base = (project_id === PERSONAL ? "/api" : "/projects/" + encodeURIComponent(project_id) + "/api") + "/assistant/works/" + encodeURIComponent(work_id);
  let view: { rounds: readonly AssistantRound[]; earlier_rounds?: string } = await page.molisWorkRequest<AssistantWorkView>(base, { control: true, ...(signal ? { signal } : {}) });
  const seen = new Set<string>();
  for (;;) {
    signal?.throwIfAborted();
    const found = view.rounds.find(round => round.run_id === run_id);
    if (found) return found;
    if (!view.earlier_rounds || seen.has(view.earlier_rounds)) throw new Error(readText("workbench.settings-evaluation.round-gone"));
    seen.add(view.earlier_rounds);
    view = await page.molisWorkRequest<AssistantRoundsPage>(base + "/rounds?before=" + encodeURIComponent(view.earlier_rounds), { control: true, ...(signal ? { signal } : {}) });
  }
}

async function startingDraft(start: FormStart, signal?: AbortSignal): Promise<Draft> {
  if (start.mode === "edit") {
    const { sample } = start, rule = sample.expectations.find(item => item.source === "evaluator")?.rule;
    return { request: sample.task?.turns.at(-1) ?? sample.initial_intent, materials: [...sample.task?.materials ?? []], capabilities: [...sample.task?.capabilities ?? []], missing: 0,
      points: rule && "points" in rule ? (rule.points ?? []).map(point => ({ requirement: point.requirement, forbidden: point.forbidden === true })) : [{ requirement: "", forbidden: false }],
      project_id: sample.project_id ?? null, origin: sample.origin };
  }
  if (start.mode === "write") return { request: "", materials: [], capabilities: [], missing: 0, points: [{ requirement: "", forbidden: false }], project_id: null, origin: { kind: "written" } };
  const [project_id, work_id, run_id] = start.draft.split(":");
  const [drafted, round] = await Promise.all([
    callEvaluation<EvaluationSampleDraft>("samples/draft", { project_id, run_id }, signal), sentRound(project_id!, work_id!, run_id!, signal),
  ]);
  // The records know a material by its ID; the conversation has the name it was given.
  const named = new Map(round.materials.map(material => [material.material_id, material.title]));
  return { request: round.text, missing: drafted.missing.length, capabilities: [...drafted.capabilities],
    materials: drafted.materials.map(({ material_id, text }, at) => ({ title: named.get(material_id) ?? readText("workbench.settings-evaluation.material-n", { n: { kind: "number", number: at + 1, style: "decimal" } }), text })),
    points: [{ requirement: "", forbidden: false }], project_id: project_id === PERSONAL ? null : project_id!, origin: { kind: "work", work_id: work_id!, run_id: run_id!, at: round.started_at } };
}

/** The form for one of the person's own questions: what to do, what it gets, what makes it right; saved, and tried there if they want. */
export function openForm(root: HTMLElement, start: FormStart, changed: () => Promise<void>): void {
  const editing = start.mode === "edit" ? start.sample : undefined;
  const side = openSide(root, readText(editing ? "workbench.settings-evaluation.edit-question" : "workbench.settings-evaluation.new-question"));
  let draft: Draft | undefined, trying: "no" | "run" | EvaluationRoundDetail = "no", saving = false, problem = "", pasting = false, deleting = false;
  let pasted = { title: "", text: "" };
  // One question for as long as the form is open: saving again after a try that did not start is the same question, not a second one.
  const sample_id = editing?.sample_id ?? "own-" + crypto.randomUUID();
  let saved: { readonly version: number; readonly as: string } | undefined;

  /** What is typed is kept as typed before anything redraws (decision 91: never altered, only the ends trimmed when saved). */
  const keep = () => {
    if (!draft) return;
    const request = side.body.querySelector<HTMLTextAreaElement>("[data-ev-request]");
    if (request) draft.request = request.value;
    side.body.querySelectorAll<HTMLInputElement>("[data-ev-point]").forEach(input => { draft!.points[Number(input.dataset.evPoint)]!.requirement = input.value; });
    const title = side.body.querySelector<HTMLInputElement>("[data-ev-paste-title]"), text = side.body.querySelector<HTMLTextAreaElement>("[data-ev-paste-text]");
    if (title && text) pasted = { title: title.value, text: text.value };
  };
  const draw = () => {
    if (!draft) return;
    const note = start.mode === "from" ? "workbench.settings-evaluation.from-note" : editing ? "workbench.settings-evaluation.edit-note" : "";
    const tryDetail = typeof trying === "object" ? trying : undefined;
    const result = tryDetail?.questions[0];
    const tryStopped = tryDetail !== undefined && tryDetail.round.state === "stopped" && (result?.verdict ?? null) === null;
    const tryDone = tryDetail !== undefined && !tryStopped;
    const busy = saving || trying === "run";
    const stoppedBox = tryStopped
      ? `<div class="ev-box" aria-live="polite" data-ev-try-stopped="${esc(tryDetail.round.stopped_by ?? "stopped")}"><div class="ev-row">${mark(null)}<strong>${esc(
          tryDetail.round.stopped_by === "model_unavailable"
            ? readText("workbench.settings-evaluation.stopped-model")
            : readText("workbench.settings-evaluation.stopped-at", {
                done: number(tryDetail.round.tally.passed + tryDetail.round.tally.failed + tryDetail.round.tally.unknown),
                total: number(tryDetail.round.tally.total),
              }),
        )}</strong></div>${tryDetail.round.stopped_by === "model_unavailable"
          ? `<p class="ev-low ev-small">${esc(readText("workbench.evaluation.error.model-unavailable"))}</p>` : ""}</div>`
      : "";
    side.body.innerHTML = `${note ? `<p class="ev-low ev-small">${esc(readText(note, editing ? { version: { kind: "number", number: editing.version + 1, style: "decimal" } } : undefined))}</p>` : ""}
      ${draft.missing ? `<p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.from-missing", { count: { kind: "number", number: draft.missing, style: "decimal" } }))}</p>` : ""}
      <label class="ev-h3" for="ev-request">${esc(readText("workbench.settings-evaluation.ask"))}</label>
      <textarea id="ev-request" class="mw-textarea" rows="3" data-ev-request placeholder="${esc(readText("workbench.settings-evaluation.ask-placeholder"))}">${esc(draft.request)}</textarea>
      <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.gets"))}</h3><div class="ev-row ev-wrap">${draft.materials.map((material, at) => `<span class="ev-chip">${icon("file")}<span>${esc(material.title)}</span>
        <button type="button" class="ev-icon" data-ev-unmaterial="${at}" aria-label="${esc(readText("workbench.settings-evaluation.remove-named", { name: material.title }))}">${icon("x")}</button></span>`).join("")}
        <button type="button" class="ev-token" data-ev-add-material aria-haspopup="menu">${icon("plus")}${esc(readText("workbench.settings-evaluation.add-material"))}</button></div>
      ${draft.capabilities.length ? `<h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.tool-results"))}</h3><div class="ev-row ev-wrap">${draft.capabilities.map((capability, at) => `<span class="ev-chip">${icon("output")}<span>${esc(capability.title)}</span>
        <button type="button" class="ev-icon" data-ev-uncap="${at}" aria-label="${esc(readText("workbench.settings-evaluation.remove-named", { name: capability.title }))}">${icon("x")}</button></span>`).join("")}</div>` : ""}
      ${pasting ? `<div class="ev-paste"><input class="mw-input" data-ev-paste-title value="${esc(pasted.title)}" aria-label="${esc(readText("workbench.settings-evaluation.material-title"))}" placeholder="${esc(readText("workbench.settings-evaluation.material-title"))}">
        <textarea class="mw-textarea" rows="4" data-ev-paste-text aria-label="${esc(readText("workbench.settings-evaluation.material-text"))}">${esc(pasted.text)}</textarea>
        <div class="ev-row">${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.add"), attrs: { "data-ev-paste-add": "" } })}</div></div>` : ""}
      <p class="ev-low ev-xs">${esc(readText(start.mode === "from" ? "workbench.settings-evaluation.gets-note-from" : "workbench.settings-evaluation.gets-note"))}</p>
      <h3 class="ev-h3">${esc(readText("workbench.settings-evaluation.right-when"))}</h3>${draft.points.map((point, at) => `<div class="ev-row ev-point">
        <button type="button" class="ev-must${point.forbidden ? " is-not" : ""}" data-ev-flip="${at}" aria-pressed="${point.forbidden}">${esc(readText(point.forbidden ? "workbench.settings-evaluation.must-not" : "workbench.settings-evaluation.must"))}</button>
        <input class="mw-input" data-ev-point="${at}" value="${esc(point.requirement)}" placeholder="${esc(readText("workbench.settings-evaluation.point-placeholder"))}" aria-label="${esc(readText("workbench.settings-evaluation.point-label", { n: { kind: "number", number: at + 1, style: "decimal" } }))}">
        ${draft!.points.length > 1 ? `<button type="button" class="ev-icon" data-ev-unpoint="${at}" aria-label="${esc(readText("workbench.settings-evaluation.remove-point"))}">${icon("x")}</button>` : ""}</div>`).join("")}
      <button type="button" class="ev-link ev-small" data-ev-add-point>${icon("plus")}${esc(readText("workbench.settings-evaluation.add-point"))}</button>
      ${problem ? `<p class="ev-problem" role="alert">${esc(problem)}</p>` : ""}
      ${trying === "run" ? `<div class="ev-box ev-row" aria-live="polite"><span class="ev-spin" aria-hidden="true"></span><span>${esc(readText("workbench.settings-evaluation.trying"))}</span></div>`
        : tryStopped ? stoppedBox
        : result ? `<div class="ev-box" aria-live="polite"><div class="ev-row">${mark(result.verdict)}<strong>${esc(readText(result.verdict === "passed" ? "workbench.settings-evaluation.tried-right" : result.verdict === "failed" ? "workbench.settings-evaluation.tried-failed" : "workbench.settings-evaluation.tried-cannot-tell"))}</strong></div>
          <p class="ev-low ev-small">${esc(readText("workbench.settings-evaluation.tried-next"))}</p></div>` : ""}
      <div class="ev-row ev-wrap ev-actions">${tryDone ? renderButton({ label: readText("workbench.settings-evaluation.done"), attrs: { "data-ev-side-close": "" } })
        : tryStopped ? `${renderButton({ label: readText("workbench.settings-evaluation.save-and-try"), attrs: { "data-ev-save": "try" }, disabled: busy })}${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.done"), attrs: { "data-ev-side-close": "" } })}`
        : `${renderButton({ label: readText("workbench.settings-evaluation.save-and-try"), attrs: { "data-ev-save": "try" }, disabled: busy })}${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.just-save"), attrs: { "data-ev-save": "" }, disabled: busy })}`}
        <span class="ev-gap"></span>${editing && !deleting ? renderButton({ variant: "danger-outline", label: readText("workbench.settings-evaluation.delete"), attrs: { "data-ev-delete": "" }, disabled: busy }) : ""}</div>
      ${editing && deleting ? `<div class="ev-box ev-small" role="alert"><p>${esc(readText("workbench.settings-evaluation.delete-what", { title: editing.title }))}</p><div class="ev-row ev-wrap">
        ${renderButton({ variant: "secondary", label: readText("workbench.settings-evaluation.delete-keep"), attrs: { "data-ev-delete-keep": "" } })}${renderButton({ variant: "danger", label: readText("workbench.settings-evaluation.delete-this"), attrs: { "data-ev-delete-sure": "" } })}</div></div>` : ""}
      <p class="ev-low ev-xs">${esc(readText("workbench.settings-evaluation.form-foot"))}</p>`;
  };

  const save = async (andTry: boolean) => {
    if (saving || trying === "run") return;
    keep();
    const request = draft!.request.trim(), points = draft!.points.filter(point => point.requirement.trim());
    problem = !request ? readText("workbench.settings-evaluation.ask-first") : !points.length ? readText("workbench.settings-evaluation.point-first") : "";
    if (problem) { draw(); return; }
    saving = true;
    draw();
    try {
      const body = (version: number): EvaluationSampleInput => ({
        sample_id, version, title: request, purpose: "own", work_mode: "assistant", project_id: draft!.project_id, initial_intent: request, query: {},
        ...(draft!.origin ? { origin: draft!.origin } : {}),
        task: { turns: [request], ...(draft!.materials.length ? { materials: draft!.materials } : {}), ...(draft!.capabilities.length ? { capabilities: draft!.capabilities } : {}) },
        expectations: [{ expectation_id: "answer", stage: "delivery", description: request, source: "evaluator", rule: { evaluator_id: sample_id, evaluator_version: String(version), rubric: request,
          points: points.map((point, at) => ({ point_id: `p${at + 1}`, requirement: point.requirement.trim(), ...(point.forbidden ? { forbidden: true } : {}) })) } }],
      });
      // Saved as it stands already (a try that did not start, pressed again): only the try is left to do.
      const as = JSON.stringify(body(0));
      if (saved?.as !== as) {
        const version = (saved?.version ?? editing?.version ?? 0) + 1;
        await callEvaluation("samples/put", body(version), side.signal);
        if (side.signal.aborted) return;
        saved = { version, as };
        await changed();
        if (side.signal.aborted) return;
      }
      if (!andTry) { side.close(); return; }
      trying = "run"; draw();
      const round = await callEvaluation<EvaluationRoundView>("rounds/start", { scope: { kind: "samples", sample_ids: [sample_id] } }, side.signal);
      if (side.signal.aborted) return;
      const waitForRound = async (): Promise<EvaluationRoundDetail | null> => {
        let reading = false, dirty = false, lost = false;
        return new Promise((resolve, reject) => {
          let settled = false;
          const finish = (value: EvaluationRoundDetail | null, error?: unknown) => {
            if (settled) return;
            settled = true;
            stream?.close();
            side.signal.removeEventListener("abort", onAbort);
            if (error !== undefined) reject(error);
            else resolve(value);
          };
          const onAbort = () => finish(null);
          const check = async () => {
            if (settled || side.signal.aborted) return;
            if (reading) { dirty = true; return; }
            reading = true;
            try {
              const detail = await callEvaluation<EvaluationRoundDetail>("rounds/get", { round_id: round.round_id }, side.signal);
              if (side.signal.aborted) { finish(null); return; }
              if (detail.round.state !== "running") { finish(detail); return; }
            } catch (error) {
              if (side.signal.aborted) { finish(null); return; }
              finish(null, error);
              return;
            } finally {
              reading = false;
              if (dirty && !settled && !side.signal.aborted) { dirty = false; void check(); }
            }
          };
          const stream = globalThis.molisWorkSubscribeShellEvents?.({
            frame(frame) { if (frame.kind === "reset" || (frame.kind === "platform" && frame.topic === "evaluation")) void check(); },
            status(status) { if (status === "lost") lost = true; else if (status === "open" && lost) { lost = false; void check(); } },
          });
          side.signal.addEventListener("abort", onAbort, { once: true });
          void check();
        });
      };
      const detail = await waitForRound();
      if (!detail || side.signal.aborted) return;
      await changed();
      if (side.signal.aborted) return;
      saving = false;
      trying = detail;
      draw();
    } finally {
      saving = false;
    }
  };

  side.body.parentElement!.addEventListener("click", event => {
    const target = (event.target as Element).closest<HTMLElement>("[data-ev-unmaterial],[data-ev-uncap],[data-ev-add-material],[data-ev-paste-add],[data-ev-flip],[data-ev-unpoint],[data-ev-add-point],[data-ev-save],[data-ev-delete],[data-ev-delete-keep],[data-ev-delete-sure]");
    if (!target || !draft) return;
    keep();
    const data = target.dataset;
    if (data.evUnmaterial !== undefined) { draft.materials.splice(Number(data.evUnmaterial), 1); draw(); }
    else if (data.evUncap !== undefined) { draft.capabilities.splice(Number(data.evUncap), 1); draw(); }
    else if (data.evFlip !== undefined) { const point = draft.points[Number(data.evFlip)]!; point.forbidden = !point.forbidden; draw(); }
    else if (data.evUnpoint !== undefined) { draft.points.splice(Number(data.evUnpoint), 1); draw(); }
    else if (data.evAddPoint !== undefined) { draft.points.push({ requirement: "", forbidden: false }); draw(); side.body.querySelector<HTMLInputElement>(`[data-ev-point="${draft.points.length - 1}"]`)?.focus(); }
    else if (data.evAddMaterial !== undefined) openMenu(target, [
      { label: readText("workbench.settings-evaluation.paste-text"), chosen: false, choose: () => { problem = ""; pasting = true; } },
      { label: readText("workbench.settings-evaluation.from-file"), chosen: false, choose: () => pickFile() },
    ], draw, undefined, event);
    else if (data.evPasteAdd !== undefined) {
      const title = side.body.querySelector<HTMLInputElement>("[data-ev-paste-title]")?.value.trim() ?? "";
      const text = side.body.querySelector<HTMLTextAreaElement>("[data-ev-paste-text]")?.value ?? "";
      if (!title || !text.trim()) {
        problem = readText("workbench.settings-evaluation.paste-required");
        draw();
        side.body.querySelector<HTMLInputElement | HTMLTextAreaElement>(!title ? "[data-ev-paste-title]" : "[data-ev-paste-text]")?.focus();
        return;
      }
      problem = "";
      draft.materials.push({ title, text });
      pasting = false;
      pasted = { title: "", text: "" };
      draw();
    } else if (data.evSave !== undefined) {
      if (saving || trying === "run") return;
      void save(data.evSave === "try").catch(error => {
        if (side.signal.aborted) return;
        trying = "no";
        draw();
        showFailure(error);
      });
    }
    // Deleting takes every version and every result with it and cannot be undone: it says so, and asks (DESIGN.md, irreversible actions).
    else if (data.evDelete !== undefined && editing) { deleting = true; draw(); side.body.querySelector<HTMLElement>("[data-ev-delete-keep]")?.focus(); }
    else if (data.evDeleteKeep !== undefined) { deleting = false; draw(); }
    else if (data.evDeleteSure !== undefined && editing) {
      void callEvaluation("samples/remove", { sample_id: editing.sample_id, delete_runs: true }).then(changed).then(() => side.close(), showFailure);
    }
  });
  /** A text file of this computer, read whole, as one material under its own name. */
  const pickFile = () => {
    const input = document.createElement("input");
    input.type = "file";
    // Read as text: a file that is not text would come in as noise.
    input.accept = "text/*,.md,.csv,.json,.txt,.tsv,.xml,.yaml,.yml,.html";
    input.addEventListener("change", () => {
      const file = input.files?.[0];
      if (!file) return;
      void file.text().then(
        text => { if (!draft || !side.body.isConnected) return; keep(); draft.materials.push({ title: file.name, text }); draw(); },
        error => { showFailure(error); },
      );
    });
    input.click();
  };
  side.body.innerHTML = `<p class="ev-low mw-loading" role="status">${esc(readText("workbench.settings-evaluation.loading"))}</p>`;
  void startingDraft(start, side.signal).then(made => { if (side.signal.aborted) return; draft = made; draw(); side.body.querySelector<HTMLElement>("[data-ev-request]")?.focus(); }, error => { if (side.signal.aborted) return; side.close(); showFailure(error); });
}

