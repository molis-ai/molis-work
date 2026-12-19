import { CODING_PLUGIN_ID } from "../../contract.js";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { mountInputEditor } from "./input-editor.js";
import { codingDraft } from "../draft.js";
import { composerModels } from "../composer-model.js";
import { cooperationClient } from "../cooperation.js";
import { inputReceipts } from "../input-receipts.js";
import { stepReports } from "../steps.js";
import { subagentGroups } from "../subagents.js";
import { planProgress } from "../plan-progress.js";
import { codingUsageSummary } from "../../usage.js";
import { openChild } from "./board.js";
import { usageMeter } from "../usage-meter.js";
import { writerIntegration } from "../writer-integration.js";
import { codingMentions } from "../mentions.js";
import { mountCodingComposer } from "./composer-mount.js";
import { controls, drawComposer } from "./controls.js";
import { configurationChanged, refreshState } from "./configuration.js";
import { draftKey, showReviews } from "./helpers.js";
import type { Page } from "./page.js";
import { readCurrent } from "./read.js";
import { api, sessionPath, status } from "./request.js";
import { renderRuns } from "./runs.js";
import { select } from "./select.js";

/** Puts words in the composer for the person to send or change; text already there stays, with the new words after it. */
function prefill(page: Page, text: string, keep: boolean) {
  const { input, refs } = page;
  if (input.disabled) return;
  const next = keep && input.value.trim() ? input.value + "\n\n" + text : text;
  if (input.value !== next) {
    input.value = next;
    window.molisFit?.(input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  }
  refs.composer.focus();
}

/** The composer's draft: what is typed and what the next round is given, saved to the session. */
function mountDraft(page: Page) {
  const { input, s } = page;
  page.refs.draft = codingDraft({
    lifetime: page.lifetime, input, current: () => s.current, onTheWay: id => page.refs.inputReceipts.onTheWay(id), key: id => draftKey(page, id),
    write: (id, body, premise) => page.refs.inputEditor.write(id, body, undefined, premise),
    premise: id => page.refs.inputEditor.premise(id),
    confirmed: id => page.refs.inputEditor.confirmed(id),
    choices: {
      action_tools: s.actionSelections, character: s.characterSelections, character_skill_ids: s.characterSkills, configuration: s.configurations, materials: s.materialSelections,
      mcp_sources: s.mcpSourceSelections, mcp_tools: s.mcpSelections, skills: s.methodSelections, question_drafts: s.questionDrafts,
    },
  });
}

/** The round's side of the page: its plan and the reports of a step, its subtasks in the results panel, the usage meter and the model controls. */
function mountRoundParts(page: Page) {
  const { readText, host, lifetime, q, refs, s } = page;
  refs.integrations = writerIntegration({ lifetime, translate: readText, q, api: s.ports.api, reviews: (box, workspace) => showReviews(page, box, [], null, workspace), status: s.ports.status });
  refs.stepReports = stepReports({ ...s.ports, prepareRework: reason => refs.plans.prepareStepRework(reason), receipts: host.receipts });
  refs.planProgress = planProgress({ ...s.ports, roleLabel: id => s.ROLE_NAMES[id], openStep: (runId, stepId) => refs.stepReports.open(s.current, runId, stepId), from: node => refs.inputReceipts.from(node), word: state => host.receipts.step(state) });
  refs.subagents = subagentGroups({
    openConversation: (_session, run, child) => openChild(page, run, child),
    ...s.ports, roleName: id => s.ROLE_NAMES[id] || id || "Agent", openIntegration: refs.integrations.open, usageSummary: usage => codingUsageSummary(usage, readText),
    explainFailure: child => refs.timeline.explainFailure(child),
    prepareRework: async (id, runId, child, notes) => {
      if (s.current !== id) return;
      const instruction = uiText.text("coding.rework.instruction", { subagent: child.subagent_id, run: runId, path: child.workspace_path ?? "", task: child.task, notes });
      await refs.draft.append(id, text => text.trim() ? text + "\n\n" + instruction : instruction, uiText.text("coding.rework.saved-not-added"));
    },
  });
  refs.usageMeter = usageMeter(s.ports);
  refs.composerModels = composerModels({
    q, lifetime, translate: readText, status: s.ports.status, changed: () => configurationChanged(page), redraw: () => drawComposer(page),
    switchModel: (run, model) => api(page, sessionPath(s.current) + "/control", "POST", { kind: "switch-model", run_id: run.ref.run_id, ...model }).then(() => readCurrent(page)),
  });
}

/** The session's cooperation (mail, background commands) and the receipts of the words sent to a round under way. */
function mountCooperation(page: Page) {
  const { readText, host, input, q, refs, root, s } = page;
  refs.cooperationUi = cooperationClient({
    ...s.ports,
    openSession: (id, title) => { host.openItem(CODING_PLUGIN_ID, id, title || ""); return select(page, id); },
    refreshSessions: () => refreshState(page),
    openArtifact: (reference, title) => host.openItem(CODING_PLUGIN_ID, "/artifacts/versions/" + reference.version_uuid, title || readText("coding.attach.material")),
    rounds: () => s.allRuns.map((run, index) => ({ run_id: run.ref.run_id, number: index + 1, phase: run.phase })),
    prefill: text => prefill(page, text, false), task: () => input.value,
    // The Host attached a taken delivery to the session's materials; the page's selection follows, or the next send would drop it.
    materialsChanged: async () => {
      const id = s.current, data = await api<{ materials?: unknown[] }>(page, "/sessions/" + encodeURIComponent(id) + "?window=1");
      if (id !== s.current) return;
      s.materialSelections.set(id, data.materials || []);
      controls(page);
    },
  });
  refs.inputReceipts = inputReceipts({
    api: s.ports.api, translate: readText, q, refresh: s.ports.refresh, show: () => { if (page.lifetime.alive && refs.draft.owns(s.current)) renderRuns(page, s.allRuns.slice(-1), s.allRuns); },
    find: <Found extends Element = HTMLElement>(selector: string) => root.querySelector<Found>(selector), receipts: host.receipts,
    landed: (sent, said) => { if (s.current === sent.id) status(page, said); },
  });
}

/** What `@` names in the composer: the workspace's files, folders and definitions, read through the session on show, and each one chosen as its exact reference. */
function mountMentions(page: Page) {
  const { readText, s } = page, base = () => "/sessions/" + encodeURIComponent(s.current);
  page.refs.mentions = codingMentions({
    translate: readText, workspace: () => s.workspaceId,
    files: (key, signal) => api(page, base() + "/files?workspace_id=" + encodeURIComponent(key), "GET", undefined, signal),
    symbols: (key, path, signal) => api(page, base() + "/symbols?workspace_id=" + encodeURIComponent(key) + "&path=" + encodeURIComponent(path), "GET", undefined, signal),
    pick: (key, entry, signal) => api(page, base() + "/pick?workspace_id=" + encodeURIComponent(key) + "&path=" + encodeURIComponent(entry.path) + "&kind=" + entry.kind, "GET", undefined, signal),
  });
}

/**
 * Makes the composer's side of the page: the draft first (the others save through it), then the round's parts and the cooperation,
 * and last the platform's composer itself, for no session until one is on show.
 */
export function mountComposerParts(page: Page) {
  mountDraft(page);
  mountInputEditor(page);
  mountRoundParts(page);
  mountCooperation(page);
  mountMentions(page);
  mountCodingComposer(page, "");
}
