import type {
  SkillImportCandidate,
  SkillImportPreview,
  SkillImportConfirmResult,
} from "@molis-ai/molis-work-contracts/services/skills";
import { element as el } from "../elements.js";
import { button, error, scenes, forText, enable, readText } from "./common.js";
interface InstallReplies {
  "skills/import/directory": { status: "cancelled" } | { status: "selected"; directory_id: string };
  "skills/import/preview": SkillImportPreview;
  "skills/import/confirm": SkillImportConfirmResult;
}
const installApi = <K extends keyof InstallReplies>(project: string, path: K, body: object = {}) =>
  molisWorkRequest<InstallReplies[K]>(
    "/projects/" + encodeURIComponent(project || "personal") + "/api/plugin-trust/" + path,
    { body },
  );
const formatBytes = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1048576
      ? (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + " KB"
      : (bytes / 1048576).toFixed(1) + " MB";
export const importPanel = (panel: HTMLElement, project: string, reload: () => Promise<void>) => {
  panel.hidden = false;
  panel.replaceChildren(el("h2", "", readText("workbench.characters.import-local")));
  const source = el("select", "mw-select");
  source.setAttribute("aria-label", readText("workbench.picker.source"));
  source.append(
    panel
      .closest("[data-kit-settings]")!
      .querySelector<HTMLTemplateElement>("[data-sk-import-sources]")!
      .content.cloneNode(true),
  );
  const directory = el("option", "", readText("workbench.settings-skills.project-directory"));
  directory.value = "project_directory";
  source.append(directory);
  const stage = el("div"),
    fail = el("div");
  fail.hidden = true;
  const isProject = Boolean(project && project !== "personal");
  const close = () => {
    panel.hidden = true;
    panel.replaceChildren();
  };
  const scan = button("workbench.settings-skills.find-skills", async () => {
    scan.disabled = true;
    fail.hidden = true;
    try {
      stage.replaceChildren();
      let chosenSource: { kind: "runtime"; runtime_id: string } | { kind: "project_directory"; directory_id: string } =
        { kind: "runtime", runtime_id: source.value };
      if (source.value === "project_directory") {
        const picked = await installApi(project, "skills/import/directory", {});
        if (picked.status === "cancelled") return;
        chosenSource = { kind: "project_directory", directory_id: picked.directory_id };
      }
      const found = await installApi(project, "skills/import/preview", { source: chosenSource });
      stage.replaceChildren();
      if (!found.candidates.length) {
        stage.append(el("p", "", readText("workbench.settings-skills.no-skills-found-in-this-source")));
        return;
      }
      stage.append(
        el("p", "settings-muted", readText("workbench.settings-skills.import-a-snapshot-later-changes-to-the-source")),
      );
      const list = (Array.isArray(found.scenes) ? found.scenes : scenes).filter(
        (row) => isProject || row.scope !== "project",
      );
      const values = ["assistant", ...list.map((row) => row.scene), "both"];
      const allFor = el("select", "mw-select");
      allFor.setAttribute("aria-label", readText("workbench.settings-skills.for"));
      const addOptions = (select: HTMLSelectElement, selected: string, allowUnknown = false) => {
        for (const value of values) {
          const option = el("option", "", forText(value, list));
          option.value = value;
          option.selected = value === selected;
          select.append(option);
        }
        if (allowUnknown && selected && !values.includes(selected)) {
          const extra = el("option", "", forText(selected, list));
          extra.value = selected;
          extra.selected = true;
          extra.disabled = true;
          select.append(extra);
        }
      };
      addOptions(allFor, found.applies_to);
      stage.append(allFor);
      const installed = Array.isArray(found.installed_skills) ? found.installed_skills : [];
      const choices: { c: SkillImportCandidate; check: HTMLInputElement; who: HTMLSelectElement }[] = [];
      for (const c of found.candidates) {
        const row = el("div", "skill-import-row"),
          label = el("label", "mw-check-row"),
          check = el("input");
        check.type = "checkbox";
        check.checked = c.importable;
        check.disabled = !c.importable;
        check.value = c.skill_id;
        const badge = el(
          "span",
          "mw-badge mw-badge--" + (c.change === "upgrade" ? "info" : "success"),
          readText(
            c.change === "upgrade"
              ? "workbench.settings-skills.import-change-upgrade"
              : "workbench.settings-skills.import-change-new",
          ),
        );
        badge.dataset.skImportChange = c.change;
        label.append(check, el("strong", "", c.name), badge);
        const meta = el(
          "p",
          "settings-muted",
          readText("workbench.settings-skills.import-files-size", { count: c.file_count, size: formatBytes(c.bytes) }),
        );
        meta.dataset.skImportMeta = "";
        row.append(label, meta, el("p", "settings-muted", c.description));
        const who = el("select", "mw-select");
        who.setAttribute("aria-label", c.name + " · " + readText("workbench.settings-skills.for"));
        addOptions(who, c.applies_to || found.applies_to, c.applies_to_from === "file");
        who.disabled = c.applies_to_from === "file" || !c.importable;
        row.append(who);
        if (c.reason) row.append(el("p", "settings-muted", c.reason));
        if (c.runs_scripts) row.append(el("small", "", readText("workbench.settings-skills.runs-code")));
        stage.append(row);
        choices.push({ c, check, who });
      }
      allFor.addEventListener("change", () =>
        choices.forEach(({ who }) => {
          if (!who.disabled) who.value = allFor.value;
        }),
      );
      const removedBox = el("div", "mw-alert mw-alert--warning");
      removedBox.dataset.skImportRemoved = "";
      removedBox.setAttribute("role", "status");
      removedBox.hidden = true;
      stage.append(removedBox);
      let submitted = false;
      const confirm = button(
        "workbench.settings-skills.agree-and-import",
        async () => {
          submitted = true;
          confirm.disabled = true;
          fail.hidden = true;
          try {
            const chosen = choices.filter((x) => x.check.checked);
            const result = await installApi(project, "skills/import/confirm", {
              preview_id: found.preview_id,
              skill_ids: chosen.map((x) => x.c.skill_id),
              scope: isProject ? "project" : "home",
              applies_to: chosen
                .filter((x) => x.c.applies_to_from !== "file")
                .map((x) => ({ skill_id: x.c.skill_id, applies_to: x.who.value })),
            });
            await reload();
            await enable(panel, project, result.plugin_id, close);
          } catch (cause) {
            error(fail, cause, () => scan.click());
          }
        },
        "primary",
      );
      confirm.dataset.skImportConfirm = "";
      const syncSelection = () => {
        const selected = new Set(choices.filter((x) => x.check.checked).map((x) => x.c.skill_id));
        const removed = installed.filter((item) => !selected.has(item.skill_id));
        if (removed.length) {
          removedBox.hidden = false;
          const removedList = el("ul", "mw-items");
          for (const item of removed) {
            const li = el("li", "", item.name);
            li.dataset.skImportRemovedId = item.skill_id;
            removedList.append(li);
          }
          removedBox.replaceChildren(
            el("strong", "", readText("workbench.settings-skills.import-will-remove-title", { count: removed.length })),
            el("p", "settings-muted", readText("workbench.settings-skills.import-will-remove-note")),
            removedList,
          );
        } else {
          removedBox.hidden = true;
          removedBox.replaceChildren();
        }
        confirm.disabled = submitted || selected.size === 0;
      };
      for (const { check } of choices) check.addEventListener("change", syncSelection);
      syncSelection();
      stage.append(confirm);
    } catch (cause) {
      error(fail, cause);
    } finally {
      scan.disabled = false;
    }
  });
  panel.append(source, scan, button("common.control.cancel", close, "ghost"), stage, fail);
};
