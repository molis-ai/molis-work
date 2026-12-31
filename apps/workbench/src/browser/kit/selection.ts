import type { SkillSceneBinding, SkillSceneSetRequest, SkillState } from "@molis-ai/molis-work-contracts/services/skills";
import { skillKey, skillRefOf } from "../skill-cards.js";
import { readingKeys } from "./reading.js";
import { act, readText, type Kit } from "./common.js";
import { sceneOf, type View } from "./directory.js";
import { setState } from "./editor.js";
import { downloadKit, reference } from "./view.js";
import type { KitRuntime } from "./page.js";

function focusChoice(body: HTMLElement, key: string) {
  body.querySelector<HTMLElement>(`[data-kit-v="${CSS.escape(key)}"]`)?.focus({ preventScroll: true });
}

function reset(rt: KitRuntime) {
  rt.view.query = rt.search.value = "";
  rt.view.page = 0;
  rt.view.group = "all";
  rt.view.assignment = undefined;
}

async function saveScene(rt: KitRuntime, kit: Kit, input: SkillSceneSetRequest, previous?: SkillSceneBinding) {
  rt.view.busy = true;
  rt.draw();
  try {
    const prefix = rt.project ? "/projects/" + encodeURIComponent(rt.project) : "";
    const result = await molisWorkRequest<SkillSceneBinding>(prefix + "/api/skills/scene", { body: input });
    if (rt.disposed || kit !== rt.kit) return;
    kit.catalog.bindings = [...(kit.catalog.bindings ?? []).filter(item => item.scene !== result.scene), result];
    reset(rt);
    rt.undo = previous ? { scene: result.scene, expected_revision: result.revision,
      skills: rt.project && previous.scope === "home" ? "inherit" : previous.skills } : undefined;
    rt.say(readText("workbench.kit.scene-saved"), "success", rt.undo ? { label: readText("common.control.undo"), attrs: act("scene-undo") } : undefined);
  } catch (cause) {
    rt.fail(cause, undefined, () => { reset(rt); void rt.reload(); });
  } finally {
    rt.view.busy = false;
    rt.draw();
    focusChoice(rt.body, input.scene);
  }
}

async function applyBatch(rt: KitRuntime, kit: Kit, state: SkillState) {
  const batch = rt.view.batch!;
  rt.view.busy = true;
  rt.draw();
  try {
    // The existing action authorizes and records each change independently. Retry only the remaining choices.
    for (const key of batch) {
      if (rt.disposed || kit !== rt.kit) return;
      const row = kit.byKey.get(key);
      if (row?.kind !== "skill") continue;
      const updated = await setState(rt.project, row.skill, state);
      if (rt.disposed || kit !== rt.kit) return;
      row.skill = updated;
      batch.delete(key);
    }
    rt.view.batch = undefined;
    rt.say(readText("workbench.kit.batch-saved"));
  } finally {
    rt.view.busy = false;
    if (!rt.disposed) rt.draw();
  }
}

export async function selectionAction(rt: KitRuntime, name: string, value?: string) {
  const { kit, view, body, search } = rt;
  if (!kit || view.busy) return;
  const draft = view.assignment;
  if (name === "scene" && value) {
    const initial = sceneOf(kit, value);
    reset(rt);
    view.assignment = { initial, refs: [...initial.skills] };
    rt.draw(); search.focus(); return;
  }
  if (draft && name === "scene-cancel") {
    reset(rt); rt.draw(); focusChoice(body, draft.initial.scene); return;
  }
  if (draft && (name === "scene-save" || name === "inherit"))
    return saveScene(rt, kit, { scene: draft.initial.scene, expected_revision: draft.initial.revision, skills: name === "inherit" ? "inherit" : draft.refs }, draft.initial);
  if (name === "scene-undo" && rt.undo) return saveScene(rt, kit, rt.undo);
  if (name === "batch" && view.kind === "skill") { view.batch = view.batch ? undefined : new Set(); rt.draw(); return; }
  if (name === "batch-state" && view.batch && (value === "auto" || value === "off" || value === "manual")) return applyBatch(rt, kit, value);
  if (name === "batch-export" && view.batch) {
    const references = Array.from(view.batch).flatMap(key => {
      const row = kit.byKey.get(key);
      const ref = row && reference(row);
      return ref ? [ref] : [];
    });
    const title = readText("workbench.settings-skills.skills");
    return downloadKit({ format: "molis.kit-pack", format_version: 1, exported_at: new Date().toISOString(), pack: { name: title }, references });
  }
  if (name === "unpick" && draft) {
    const index = Number(value);
    draft.refs.splice(index, 1); rt.draw();
    const remaining = rt.root.querySelectorAll<HTMLElement>("[data-unpick]");
    (remaining[index] ?? remaining[index - 1] ?? search).focus();
    return;
  }
  if (name === "pick" && value) {
    const row = kit.byKey.get(value);
    if (draft && row?.kind === "skill") {
      const ref = skillRefOf(row.skill);
      const index = draft.refs.findIndex(item => skillKey(item) === skillKey(ref));
      if (index >= 0) draft.refs.splice(index, 1); else draft.refs.push(ref);
    } else if (row?.kind === "skill" && view.batch && !view.batch.delete(value)) view.batch.add(value);
    rt.draw(); focusChoice(body, value);
  }
}

export function directoryKeys(root: HTMLElement, search: HTMLInputElement, view: View) {
  const keys = (event: KeyboardEvent) => {
    if (view.importing || view.workshop || view.asking || view.busy) return;
    readingKeys(event, root, search, !!view.item, () => root.querySelector<HTMLElement>('[data-kit-act="up"]')?.click());
  };
  document.addEventListener("keydown", keys);
  return () => document.removeEventListener("keydown", keys);
}
