import type {
  SkillCatalogEntry,
  SkillSceneChoice,
  SkillState,
  SkillInstallPreview,
  SkillBodyReadAnswer,
} from "@molis-ai/molis-work-contracts/services/skills";
import { element as el } from "../elements.js";

interface SkillReplies {
  list: { skills: SkillCatalogEntry[]; scenes?: SkillSceneChoice[] };
  set: SkillCatalogEntry;
  body: SkillBodyReadAnswer;
}
type Restore = SkillState | "inherit";
type Retry = () => void;

const readText = globalThis.t.text;
const button = (text: string, fn: () => void, variant = "secondary") => {
  const n = el("button", "mw-btn mw-btn--" + variant + " mw-btn--sm", readText(text));
  n.type = "button";
  n.addEventListener("click", fn);
  return n;
};
const projectScope = (project: string) => (project && project !== "personal" ? project : "");
const api = <K extends keyof SkillReplies>(project: string, path: K, body: object = {}, key?: string) => {
  const id = projectScope(project);
  return molisWorkRequest<SkillReplies[K]>((id ? "/projects/" + encodeURIComponent(id) : "") + "/api/skills/" + path, {
    body, key,
  });
};
const STATES = {
  off: "workbench.skill-picks.state-off",
  auto: "workbench.skill-picks.state-auto",
  manual: "workbench.skill-picks.state-manual",
};
let scenes: SkillSceneChoice[] = [];
export const getScenes = (): readonly SkillSceneChoice[] => scenes;
export const setScenes = (next: readonly SkillSceneChoice[]) => {
  scenes = Array.isArray(next) ? next.slice() : [];
};
const forText = (value: string, list: readonly SkillSceneChoice[] = scenes) =>
  value === "assistant"
    ? readText("workbench.common.assistant")
    : value === "agent"
      ? readText("workbench.settings-skills.agent")
      : value === "both"
        ? list.length
          ? readText("workbench.settings-skills.assistant-and-plugins", {
              list: globalThis.listArg(list.map((row) => row.name)),
            })
          : readText("workbench.common.assistant")
        : list.find((row) => row.scene === value)?.name || value;
const LOCKED = new Set(["plugin_disabled", "resource_invalid"]);
const key = (s: SkillCatalogEntry) => s.ref.install_id + "/" + s.ref.skill_id;
const error = (box: HTMLElement, failure: unknown, retry?: Retry) => {
  box.hidden = false;
  box.className = "mw-alert";
  box.setAttribute("role", "alert");
  const words = el("p");
  molisWorkRequest.show(words, failure, readText("common.request-client.can-t-do-that-right-now-try-again"), { retry });
  box.replaceChildren(words);
};
const stateControls = (
  skill: SkillCatalogEntry,
  project: string,
  changed: (next: SkillCatalogEntry, restore: Restore, committed: boolean) => void,
  failure: (cause: unknown, retry: Retry) => void,
  compact = false,
) => {
  const group = el("fieldset", compact ? "skill-segments" : "mw-radio-group");
  const legend = el("legend", "skill-sr", skill.name + " · " + readText("workbench.settings-skills.usage"));
  group.append(legend);
  group.disabled = !skill.availability.available && LOCKED.has(skill.availability.reason);
  for (const state of ["off", "auto", "manual"] as const) {
    const label = el("label", "mw-check-row"),
      radio = el("input");
    radio.type = "radio";
    radio.name = "skill-state-" + key(skill);
    radio.value = state;
    radio.checked = skill.state === state;
    label.append(radio, el("span", "", readText(STATES[state])));
    if (!compact)
      label.append(
        el(
          "small",
          "settings-muted",
          readText(
            state === "off"
              ? "workbench.settings-skills.never-use-this-skill"
              : state === "auto"
                ? "workbench.settings-skills.let-ai-choose-when-it-applies"
                : "workbench.settings-skills.use-only-when-you-name-it",
          ),
        ),
      );
    const set = async (requestKey: string) => {
      if (group.disabled) return;
      radio.checked = true;
      const was = skill.state,
        restore = skill.local_state ?? "inherit",
        scopeId = projectScope(project);
      group.disabled = true;
      try {
        const next = await api(scopeId, "set", {
          scope: scopeId ? "project" : "home",
          install_id: skill.ref.install_id,
          skill_id: skill.ref.skill_id,
          state,
        }, requestKey);
        Object.assign(skill, next, { enabled: next.enabled, local_state: next.local_state });
        changed(next, restore, true);
      } catch (cause) {
        radio.checked = false;
        group.querySelector<HTMLInputElement>('input[value="' + was + '"]')!.checked = true;
        failure(cause, () => void set(requestKey));
      } finally {
        group.disabled = !skill.availability.available && LOCKED.has(skill.availability.reason);
      }
    };
    radio.addEventListener("change", () => void set(crypto.randomUUID()));
    group.append(label);
  }
  return group;
};
const facts = (skill: SkillCatalogEntry | SkillInstallPreview, list: readonly SkillSceneChoice[] = scenes) => {
  const dl = el("dl", "mw-facts"),
    fact = (label: string, text?: string) => {
      if (text) dl.append(el("dt", "", readText(label)), el("dd", "", text));
    };
  fact("workbench.settings-skills.for", forText(skill.applies_to, list));
  fact(
    "workbench.settings-skills.local-agents-only",
    "native_only_reason" in skill ? skill.native_only_reason : undefined,
  );
  fact("workbench.settings-skills.when-to-use", skill.when_to_use);
  fact("workbench.settings-skills.when-not-to-use", skill.when_not_to_use);
  fact(
    "workbench.settings-skills.tools-declared-not-granted",
    globalThis.format.list.text(skill.tools) || readText("workbench.settings-skills.no-declared-tools"),
  );
  fact("workbench.settings-skills.connector-categories", globalThis.format.list.text(skill.connector_categories || []));
  fact(
    "workbench.settings-skills.included-files",
    skill.resources
      .map(
        (r) =>
          r.path +
          " · " +
          readText("workbench.settings-skills.file-bytes", { size: globalThis.format.number(r.bytes) }) +
          (r.role === "script" ? " · " + readText("workbench.settings-skills.runs-code") : ""),
      )
      .join("\n") || readText("workbench.settings-skills.no-included-files"),
  );
  fact("workbench.settings-skills.start-of-the-text", skill.excerpt);
  return dl;
};
export const preview = (
  panel: HTMLElement,
  skills?: readonly SkillInstallPreview[],
  previewScenes?: readonly SkillSceneChoice[],
) => {
  if (!skills?.length) return;
  const listScenes = Array.isArray(previewScenes) ? previewScenes : scenes;
  panel.append(el("h3", "", readText("workbench.settings-skills.skills-in-this-package")));
  const list = el("ul", "mw-items");
  for (const s of skills) {
    const row = el("li", "mw-item mw-item--stack"),
      text = el("span");
    row.append(el("span", "mw-mark", "✦"), text);
    const name = el(s.change === "removed" ? "del" : "strong", "", s.name);
    text.append(name, el("small", "", s.description), el("small", "", forText(s.applies_to, listScenes)));
    const CHANGE = {
      added: "workbench.settings.add",
      body_changed: "workbench.settings-skills.body-changed",
      resources_changed: "workbench.settings-skills.files-changed",
      removed: "workbench.settings-skills.will-be-removed",
    };
    if (s.runs_scripts) text.append(el("small", "", readText("workbench.settings-skills.runs-code")));
    if (s.connector_categories?.length)
      text.append(el("small", "", globalThis.format.list.text(s.connector_categories)));
    if (s.change) text.append(el("small", "", readText(CHANGE[s.change])));
    if (s.state === "manual" && s.change !== "removed")
      text.append(el("small", "", readText("workbench.settings-skills.manual-setting-is-kept")));
    const detail = el("details", "mw-item__more"),
      summary = el("summary", "", readText("workbench.settings-skills.details"));
    detail.append(summary, facts(s, listScenes));
    row.append(detail);
    list.append(row);
  }
  panel.append(list);
};
export const enable = async (panel: HTMLElement, project: string, pluginId: string, done: () => void) => {
  const scopeId = projectScope(project);
  const data = await api(scopeId, "list");
  if (Array.isArray(data.scenes)) setScenes(data.scenes);
  const skills = data.skills.filter((s) => s.pack.plugin_id === pluginId);
  if (!skills.length) {
    done();
    return;
  }
  panel.hidden = false;
  panel.replaceChildren(
    el(
      "h3",
      "",
      readText(
        scopeId
          ? "workbench.settings-skills.choose-skills-for-this-project"
          : "workbench.settings-skills.choose-skills-for-your-personal-space",
      ),
    ),
    el("p", "settings-muted", readText("workbench.settings-skills.off-never-use-auto-let-ai-choose-manual")),
  );
  for (const s of skills) {
    const row = el("div", "skill-enable-row"),
      fail = el("div");
    fail.hidden = true;
    row.append(
      el("strong", "", s.name),
      el("p", "settings-muted", s.description),
      stateControls(
        s,
        scopeId,
        () => {
          fail.hidden = true;
        },
        (cause, retry) => {
          error(fail, cause, retry);
          fail.querySelector("p")!.prepend(readText("workbench.settings-skills.nothing-changed") + " ");
        },
        true,
      ),
      fail,
    );
    panel.append(row);
  }
  const footer = el("div", "skill-toolbar");
  footer.append(
    button("workbench.settings-skills.later", done, "ghost"),
    button("workbench.computer-record.completed", done, "primary"),
  );
  panel.append(footer);
};

export { api, readText, button, error, scenes, forText, stateControls, facts, projectScope };
export type { Restore };
