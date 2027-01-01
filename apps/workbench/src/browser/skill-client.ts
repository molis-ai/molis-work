import type { SkillBodyReadAnswer, SkillCatalogEntry, SkillSceneChoice, SkillSettingsSetRequest } from "@molis-ai/molis-work-contracts/services/skills";

interface SkillReplies {
  list: { skills: SkillCatalogEntry[]; scenes?: SkillSceneChoice[] };
  set: SkillCatalogEntry;
  body: SkillBodyReadAnswer;
}

export function requestSkills<K extends keyof SkillReplies>(project: string | null, path: K, body: object = {}, key?: string) {
  const prefix = project ? "/projects/" + encodeURIComponent(project) : "";
  return molisWorkRequest<SkillReplies[K]>(prefix + "/api/skills/" + path, { body, key, readOnly: path !== "set" });
}

export const skillStateText = { off: "workbench.skill-picks.state-off", auto: "workbench.skill-picks.state-auto", manual: "workbench.skill-picks.state-manual" } as const;
export type SkillSetting = SkillSettingsSetRequest["state"];

/** Edit the current space even when it inherited the setting. Undo restores the choice, including inheritance. */
export async function setSkillState(project: string | null, skill: SkillCatalogEntry, state: SkillSetting, key?: string): Promise<SkillSetting> {
  const restore = skill.local_state ?? "inherit";
  const { install_id, skill_id } = skill.ref;
  const next = await requestSkills(project, "set", { scope: project ? "project" : "home", install_id, skill_id, state } satisfies SkillSettingsSetRequest, key);
  Object.assign(skill, next, { enabled: next.enabled, local_state: next.local_state });
  return restore;
}
