import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { TestContext } from "node:test";
import { partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { bindActionClient, type BoundActionClient } from "@molis-ai/molis-work-contracts/platform/actions";
import type { Blueprint, BlueprintPart, BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import { blueprintActions as a, type BlueprintAdoptionPreviewInput, type BlueprintApplyStep, type UndoStep } from "@molis-ai/molis-work-contracts/services/blueprints";
import { openTestHome } from "./test-home.js";

/** Scenes of a few parts, adopted by the person into a project of a real Host. */

export const words = { literal: "每周回顾" };
export const plugin = (plugin_uuid: string, name = "插件"): BlueprintProposal => ({ kind: "plugin", plugin_uuid, name: { literal: name } });
export const role = (instructions = "先列提纲，再写。"): BlueprintProposal => ({ kind: "role", template: { title: { literal: "编辑" }, instructions } });

export function scene(proposals: Record<string, BlueprintProposal>, layers: Record<string, BlueprintPart["layer"]> = {}): Blueprint {
  const ids = Object.keys(proposals), result = ids.find(id => ["plugin", "content"].includes(proposals[id]!.kind))!;
  return { title: words, purpose: { audience: words, work: words, inputs: words, outputs: words, first_result: words },
    parts: ids.map(part_id => ({ part_id, required: false, layer: layers[part_id] ?? "project", proposal: proposals[part_id]! })),
    steps: [{ step_id: "start", title: words, part_ids: ids }],
    example_task: { title: words, input: words, step_ids: ["start"], result: { part_id: result, location: words } } };
}
export const states = (steps: readonly (BlueprintApplyStep | UndoStep)[]) =>
  Object.fromEntries(steps.map(step => [step.part_id, step.state === "skipped" ? step.reason : step.state === "applied" ? step.outcome : step.state]));

export async function adopt(user: BoundActionClient, blueprint: Blueprint, request_id: string, target: BlueprintAdoptionPreviewInput["target"] = { kind: "current_project" }) {
  const { draft } = await user.invoke(a.draftSave, { blueprint });
  const part_ids = blueprint.parts.map(part => part.part_id);
  const preview = await user.invoke(a.preview, { source: draft.source, target, part_ids });
  const request = { preview_id: preview.preview_id, part_ids, request_id };
  return { preview, request, decisions: Object.fromEntries(preview.parts.map(part => [part.part_id, part.decision === "skip" ? part.reason : part.decision])), applied: await user.invoke(a.apply, request) };
}

export async function hostWithProject(t: TestContext, host?: NonNullable<Parameters<typeof openTestHome>[1]>["host"]) {
  const home = mkdtempSync(join(tmpdir(), "molis-scene-owners-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  const served = await openTestHome(t, { homeDirectory: home, ...(host && { host }) }), project = await served.createProject("采用");
  const caller = await served.host.localPersonContext(project.reference);
  const user = bindActionClient(served.host.actionClient(project.reference), () => caller);
  const open = async () => (await user.invoke(partitionPluginActions.get, {})).plugins;
  return { ...served, home, project, user, open };
}
