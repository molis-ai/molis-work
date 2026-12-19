import { catalogLabels, materialLabels, methodLabel } from "../../material-labels.js";
import { isTerminalOrReconcilingAgentPhase } from "@molis-ai/molis-work-contracts/services/agent-host";
import { format, listArg, icon, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { codingUsageSummary } from "../../usage.js";
import { el } from "../dom.js";
import { phaseRing } from "./helpers.js";
import { status } from "./request.js";
import type { Page } from "./page.js";
import type { FrozenSetup, RunView } from "./shapes.js";

type Fact = readonly [label: string, value: string, path?: boolean];

/** What a round was set up with: each part it used is a line, and what it did not use is named once. */
function factsOf(page: Page, run: RunView): { values: Fact[]; unused: string[] } {
  const { readText } = page, f: FrozenSetup = run.frozen, values: Fact[] = [[readText("coding.facts.model"), f.model_id], [readText("coding.facts.usage"), codingUsageSummary(run.usage, readText)], [readText("coding.facts.scope"), f.directory?.canonical_path || readText("coding.facts.no-directory"), true]], unused: string[] = [];
  if (f.subagent_workspaces?.length) values.push([readText("coding.facts.subagent-dirs"), format.list.text(f.subagent_workspaces.map(item => item.directory.canonical_path)), true]);
  values.push([readText("coding.facts.role"), f.role_id]);
  if (f.skills.length) {
    const label = catalogLabels(page.s.state.skills ?? []);
    values.push([readText("coding.facts.methods"), format.list.text(f.skills.map(skill => skill.origin === "own" ? methodLabel(skill) : label(skill)))]);
  } else unused.push(readText("coding.attach.method"));
  if ((f.action_tools || []).length) values.push([readText("coding.facts.actions"), format.list.text((f.action_tools || []).map(ref => ref.capability_id + " · " + ref.provider_id))]);
  else unused.push(readText("coding.attach.actions"));
  if (f.mcp_tools?.length) values.push([readText("coding.facts.mcp"), format.list.text(f.mcp_tools.map(tool => (tool.server_label || tool.server) + " / " + tool.tool + " · " + readText("coding.facts.configuration", { version: tool.configuration_version }) + " · " + tool.version))]);
  else unused.push("MCP");
  if ((f.mcp_sources || []).length) values.push([uiText.text("coding.facts.mcp-sources"), format.list.text((f.mcp_sources || []).map(source => (source.server_label || source.server) + " · " + uiText.text("coding.facts.configuration", { version: source.configuration_version })))]);
  else unused.push(uiText.text("coding.facts.mcp-source-kind"));
  if (f.character) values.push([uiText.text("coding.facts.character"), f.character.title], [uiText.text("coding.facts.host-tools"), format.list.text(f.host_tools ?? []) || uiText.text("coding.facts.no-host-tools")]);
  else unused.push(uiText.text("coding.attach.character"));
  // Each piece with the version this round read; a round from before that was kept says so rather than guessing from the file now.
  const labels = materialLabels(f.text_materials);
  if (f.text_materials.length) values.push([uiText.text("coding.facts.materials"), format.list.text(f.text_materials.map((material, at) => {
    if (material.source_version_uuid !== undefined) return labels[at] || uiText.text("coding.turn.material");
    const name = labels[at] || material.material_id;
    return material.read_revision ? uiText.text("coding.facts.material-read", { name, version: material.read_revision.startsWith("size:") ? material.read_revision : material.read_revision.slice(0, 12) })
      : uiText.text("coding.facts.material-unrecorded", { name });
  }))]);
  else unused.push(uiText.text("coding.attach.material"));
  if (f.compaction) values.push([uiText.text("coding.facts.compaction"), uiText.text("coding.facts.compaction-value", { tokens: f.compaction.above_tokens })]);
  if (!run.usage.compaction && run.activity.some(item => item.name === "compaction")) values.push([uiText.text("coding.facts.usage-scope"), uiText.text("coding.facts.usage-scope-value")]);
  return { values, unused };
}

/**
 * The run details: what the round was set up with, one line per fact, folded under its state. Paths, capability ids and
 * token counts are for the person who goes looking, so they stay closed at the bottom of the panel (screen-polish §6.5,
 * POLISH-27); a fold the person opened stays open across redraws.
 */
function drawFacts(page: Page, result: HTMLElement, run: RunView, count: number, facts: { values: Fact[]; unused: string[] }) {
  const { s } = page, phaseLabel = s.phases[run.phase] || run.phase;
  const tone = run.phase === "completed" ? "done" : run.phase === "failed" ? "failed" : isTerminalOrReconcilingAgentPhase(run.phase) ? "idle" : "live";
  const fold = el("details", "", "coding-run-details mw-disclosure"), head = el("summary", "", "coding-facts-head"), phase = el("span", phaseLabel, "coding-facts-phase"), list = el("dl");
  fold.dataset.codingRunDetails = "";
  fold.open = Boolean(result.querySelector<HTMLDetailsElement>(":scope > [data-coding-run-details]")?.open);
  phase.dataset.tone = tone;
  phase.dataset.mwState = phaseRing(run.phase);
  head.append(el("h3", uiText.text("coding.results.run-details")), phase, el("span", uiText.text("coding.turn.number", { number: count }), "coding-facts-round"));
  head.insertAdjacentHTML("beforeend", icon("chevron-down"));
  for (const [label, value, path] of facts.values) {
    list.append(el("dt", label), el("dd", value, path ? "is-path" : ""));
  }
  fold.append(head, list);
  if (facts.unused.length) fold.append(el("p", uiText.text("coding.facts.unused", { what: listArg(facts.unused) }), "coding-facts-unused"));
  result.replaceChildren(fold);
}

/** The results panel's facts of the latest round; with no round it says there is nothing yet. */
export function renderFacts(page: Page, all: readonly RunView[]) {
  const { q, s } = page, result = q("[data-coding-result]"), run = s.lastRun;
  if (!run) {
    result.textContent = uiText.text("coding.facts.empty");
    delete result.dataset.content;
    if (s.statusKey !== "idle") {
      s.statusKey = "idle";
      status(page, "");
    }
    return;
  }
  const facts = factsOf(page, run), key = JSON.stringify([all.length, s.phases[run.phase] || run.phase, facts.values, facts.unused]);
  if (result.dataset.content !== key) {
    drawFacts(page, result, run, all.length, facts);
    result.dataset.content = key;
  }
  const next = run.ref.run_id + ":" + run.phase + ":" + run.stop_reason;
  // The round's own footer shows its live state and outcome; this line only carries a failure worth reading twice, in words read from
  // the run's structured facts (its `stop_reason` is for developers).
  if (s.statusKey !== next) {
    s.statusKey = next;
    const explained = run.phase === "failed" ? page.refs.timeline.explainFailure(run) : null;
    status(page, run.phase === "failed" ? explained?.title || s.phases.failed || "" : "", run.phase === "failed");
  }
}
