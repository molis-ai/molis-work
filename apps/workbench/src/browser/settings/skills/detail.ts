import type { SkillCatalogEntry, SkillUnavailableReason } from "@molis-ai/molis-work-contracts/services/skills";
import { element as el } from "../elements.js";
import { api, readText, button, error, forText, stateControls, facts, projectScope, type Restore } from "./common.js";
const WHY = {
  plugin_disabled: "workbench.settings-skills.the-plugin-is-disabled-your-settings-will-apply",
  resource_invalid: "workbench.settings-skills.the-skill-or-its-files-are-missing-reinstall",
  requires_unmet: "workbench.settings-skills.a-required-capability-is-unavailable",
  connection_missing: "workbench.settings-skills.connect-the-required-service-first",
  native_only: "workbench.settings-skills.this-skill-requires-a-local-agent",
  not_applicable: "workbench.settings-skills.not-applicable-to-the-current-execution-mode",
} satisfies Record<SkillUnavailableReason, string>;

// The page's own notice under the toolbar: 已保存, with 撤销 putting back the state it had.
const saved = (
  notice: HTMLElement,
  skill: SkillCatalogEntry,
  project: string,
  restore: Restore,
  redraw: () => void,
) => {
  notice.hidden = false;
  notice.className = "mw-alert";
  notice.replaceChildren(el("p", "", readText("workbench.placement.saved")));
  const undo = button("workbench.context-bus.undo", async () => {
    undo.disabled = true;
    const scopeId = projectScope(project);
    try {
      const next = await api(scopeId, "set", {
        scope: scopeId ? "project" : "home",
        install_id: skill.ref.install_id,
        skill_id: skill.ref.skill_id,
        state: restore,
      });
      Object.assign(skill, next, { enabled: next.enabled, local_state: next.local_state });
      notice.hidden = true;
      redraw();
    } catch (cause) {
      error(notice, cause, redraw);
    }
  });
  const actions = el("div", "mw-alert__actions");
  actions.append(undo);
  notice.append(actions);
};
// One Skill as 08 drew it, into box; redraw after its state changed, the notice saying so with undo.
export const detail = (
  box: HTMLElement,
  skill: SkillCatalogEntry,
  project: string,
  { notice, redraw }: { notice: HTMLElement; redraw(): void },
) => {
  const header = el("header"),
    title = el("h3", "", skill.name);
  title.tabIndex = -1;
  header.append(
    title,
    el("p", "", skill.description),
    el("p", "settings-muted", [skill.pack.title, skill.pack.publisher_label].filter(Boolean).join(" · ")),
    el(
      "p",
      "settings-muted",
      readText(
        skill.pack.scope === "home" ? "workbench.index.personal-space" : "workbench.settings-skills.current-project",
      ),
    ),
  );
  const failure = el("div");
  failure.hidden = true;
  box.append(
    header,
    stateControls(
      skill,
      project,
      (_, restore, committed) => {
        failure.hidden = true;
        redraw();
        if (committed) saved(notice, skill, project, restore, redraw);
      },
      (cause, retry) => error(failure, cause, retry),
    ),
    failure,
  );
  if (!skill.availability.available) {
    const reason = el("div", "mw-alert");
    reason.setAttribute("role", "status");
    reason.append(
      el("p", "", readText(WHY[skill.availability.reason])),
      ...(skill.availability.detail ? [el("p", "settings-muted", skill.availability.detail)] : []),
    );
    if (skill.availability.reason === "connection_missing") {
      const scopeId = projectScope(project);
      const connect = el("a", "mw-btn mw-btn--link", readText("workbench.settings-skills.manage-connections"));
      connect.href = "/settings/connections" + (scopeId ? "?project=" + encodeURIComponent(scopeId) : "");
      reason.append(connect);
    }
    box.append(reason);
  }
  box.append(facts(skill));
  if (skill.state !== "off" && skill.availability.available) {
    const full = el("div"),
      open = button(
        "workbench.settings-skills.read-full-text",
        async () => {
          open.disabled = true;
          try {
            const result = (await api(project, "body", { refs: [skill.ref] })).results[0];
            if (!result.ok)
              throw new Error(readText("workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the"));
            full.replaceChildren(el("pre", "skill-full-text", result.body));
          } catch (cause) {
            error(full, cause, redraw);
            open.disabled = false;
          }
        },
        "link",
      );
    open.dataset.skBody = "";
    box.append(open, full);
  }
  if (skill.enabled)
    box.append(
      el(
        "p",
        "settings-muted",
        readText("workbench.settings-skills.enabled") +
          " · " +
          globalThis.format.date(skill.enabled.at, "date") +
          " · " +
          (skill.enabled.by === "person" || skill.enabled.by === "owner"
            ? readText("workbench.settings-skills.enabled-by-person")
            : readText("workbench.settings-skills.enabled-by-system")) +
          " · " +
          readText(
            skill.enabled.scope === "home"
              ? "workbench.settings-navigation.scope-global"
              : "workbench.settings-navigation.scope-project",
          ),
      ),
    );
  if (skill.last_used)
    box.append(
      el(
        "p",
        "mw-list-detail__used",
        readText("workbench.settings-skills.last-used") +
          " · " +
          globalThis.format.date(skill.last_used.at, "datetime") +
          " · " +
          forText(skill.last_used.caller),
      ),
    );
  const nextStep: Record<string, string> = {
    plugin_disabled: "workbench.home-plugin-page.enable-plugin",
    resource_invalid: "workbench.settings-skills.reinstall",
  };
  const link = el(
    "a",
    "mw-btn mw-btn--link",
    readText(
      !skill.availability.available && nextStep[skill.availability.reason]
        ? nextStep[skill.availability.reason]
        : "workbench.settings-skills.manage-package",
    ),
  );
  link.href = "/projects/" + encodeURIComponent(project || "personal") + "/settings/plugins";
  box.append(link);
  return title;
};
