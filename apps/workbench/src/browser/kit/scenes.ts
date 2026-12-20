import type { SkillSceneChoice, SkillScope } from "@molis-ai/molis-work-contracts/services/skills";
import { listArg, readText, skillUi } from "./common.js";

/**
 * Single source of truth for the active plugin scenes a Skill can be bound to in the current scope, owned by `molisSkillUI`
 * (`settings/skills/common.ts`) and updated from the Host runtime's `kit.catalog.list` answer.
 */
const scenesList = (): readonly SkillSceneChoice[] => skillUi()?.getScenes?.() ?? [];

export function setSkillScenes(scenes: readonly SkillSceneChoice[]): void {
  skillUi()?.setScenes?.(scenes);
}

export function skillScenes(scope?: SkillScope): ReadonlyArray<SkillSceneChoice> {
  const list = scenesList();
  return scope === "home" ? list.filter(row => row.scope !== "project") : list;
}

/** Who one entry is: the Assistant, plugin work in general, or the plugin that declares the scene. */
export const sceneWord = (consumer: string) => consumer === "assistant" ? readText("workbench.common.assistant")
  : consumer === "agent" ? readText("workbench.settings-skills.agent") : scenesList().find(row => row.scene === consumer)?.name ?? consumer;

/** `both`: the Assistant and every active plugin scene in scope. */
export const bothWord = (scope?: SkillScope) => {
  const names = skillScenes(scope).map(row => row.name);
  return names.length ? readText("workbench.settings-skills.assistant-and-plugins", { list: listArg(names) }) : readText("workbench.common.assistant");
};
