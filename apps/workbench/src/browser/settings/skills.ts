import type {
  SkillBodyReadAnswer,
  SkillCatalogEntry,
  SkillImportCandidate,
  SkillImportConfirmRequest,
  SkillImportConfirmResult,
  SkillImportPreview,
  SkillInstallPreview,
  SkillSceneChoice,
  SkillState,
  SkillUnavailableReason,
} from "@molis-ai/molis-work-contracts/services/skills";
import { stepOf } from "@molis-ai/molis-work-plugin-sdk/browser";
import { stripSkillFrontmatter } from "@molis-ai/molis-work-plugin-sdk/skill-ref";
import { readMarkdown } from "./markdown.js";
import { actionButton, element as el } from "./elements.js";

interface SkillReplies {
  list: { skills: SkillCatalogEntry[]; scenes?: SkillSceneChoice[] };
  set: SkillCatalogEntry;
  body: SkillBodyReadAnswer;
}
interface InstallReplies {
  "skills/import/directory": { status: "cancelled" } | { status: "selected"; directory_id: string };
  "skills/import/preview": SkillImportPreview;
  "skills/import/confirm": SkillImportConfirmResult;
}
type Restore = SkillState | "inherit";
type Retry = () => void;

const readText = globalThis.t.text;
const button = (text: string, fn: () => void, variant = "secondary") => {
  const n = actionButton(readText(text), variant);
  n.addEventListener("click", fn);
  return n;
};
const api = <K extends keyof SkillReplies>(project: string, path: K, body: object = {}, key?: string) => {
  return molisWorkRequest<SkillReplies[K]>((project ? "/projects/" + encodeURIComponent(project) : "") + "/api/skills/" + path, {
    body,
    key,
    readOnly: path === "list" || path === "body",
  });
};
const installApi = <K extends keyof InstallReplies>(project: string, path: K, body: object = {}) =>
  molisWorkRequest<InstallReplies[K]>(
    "/projects/" + encodeURIComponent(project || "personal") + "/api/plugin-trust/" + path,
    { body },
  );

const STATES = {
  off: "workbench.skill-picks.state-off",
  auto: "workbench.skill-picks.state-auto",
  manual: "workbench.skill-picks.state-manual",
};
const CHANGE = {
  added: "workbench.settings.add",
  body_changed: "workbench.settings-skills.body-changed",
  resources_changed: "workbench.settings-skills.files-changed",
  removed: "workbench.settings-skills.will-be-removed",
};
const WHY = {
  plugin_disabled: "workbench.settings-skills.the-plugin-is-disabled-your-settings-will-apply",
  resource_invalid: "workbench.settings-skills.the-skill-or-its-files-are-missing-reinstall",
  requires_unmet: "workbench.settings-skills.a-required-capability-is-unavailable",
  connection_missing: "workbench.settings-skills.connect-the-required-service-first",
  native_only: "workbench.settings-skills.this-skill-requires-a-local-agent",
} satisfies Record<SkillUnavailableReason, string>;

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
const skillKey = (s: SkillCatalogEntry) => s.ref.install_id + "/" + s.ref.skill_id;
const formatBytes = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1048576
      ? (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + " KB"
      : (bytes / 1048576).toFixed(1) + " MB";

const showError = (box: HTMLElement, failure: unknown, retry?: Retry) => {
  box.hidden = false;
  box.className = "mw-alert";
  box.setAttribute("role", "alert");
  const words = el("p");
  molisWorkRequest.show(words, failure, readText("common.request-client.can-t-do-that-right-now-try-again"), { retry });
  box.replaceChildren(words);
};

interface SettingChange {
  state: Restore;
  key?: string;
  saved(restore: Restore): void;
  failed(cause: unknown): void;
}
const settingId = (project: string, { ref }: SkillCatalogEntry) => JSON.stringify([project, ref.install_id, ref.skill_id]);
const undoVersion = (skill: SkillCatalogEntry) => JSON.stringify([skillKey(skill), skill.settings_revision, skill.local_state]);
const unconfirmed = new WeakSet<SkillCatalogEntry>();
const pendingSettings = new Map<string, SettingChange & { skill: SkillCatalogEntry; done: Promise<void> }>();

// Saving and undoing change the same setting. Only the last press owns the controls,
// but every successful write supplies the state the next press can restore.
const writeSetting = (project: string, skill: SkillCatalogEntry, request: SettingChange) => {
  const id = settingId(project, skill);
  const undoFrom = request.key ? undefined : undoVersion(skill);
  const latest = () => pendingSettings.get(id)!;
  const accept = (next: SkillCatalogEntry) => {
    const target = latest().skill;
    Object.assign(target, next, { enabled: next.enabled, local_state: next.local_state });
    unconfirmed.delete(target);
  };
  const verify = async () => {
    const target = latest().skill;
    unconfirmed.add(target);
    const current = (await api(project, "list")).skills.find(item => settingId(project, item) === id);
    if (!current) throw new Error(readText("workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the"));
    if (target === latest().skill) accept(current);
  };
  const save = async (): Promise<void> => {
    let restore: Restore;
    try {
      // A missing receipt can mean either outcome. Read this scope before the next requested change.
      if (unconfirmed.has(latest().skill)) await verify();
      restore = latest().skill.local_state ?? "inherit";
      const before = undoVersion(latest().skill);
      if (!undoFrom || undoFrom === before) {
        const next = await api(project, "set", {
          scope: project ? "project" : "home", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: request.state,
        }, request.key);
        // A reload can already show a later choice, for both Save and Undo.
        const visible = latest().skill;
        if (before !== undoVersion(visible) && undoVersion(next) !== undoVersion(visible)) await verify();
        else accept(next);
      }
      if (latest() !== change) return;
    } catch (cause) {
      if (stepOf(cause) === "check_result") unconfirmed.add(latest().skill);
      if (latest() === change) change.failed(cause);
      return;
    } finally {
      if (latest() === change) pendingSettings.delete(id);
    }
    change.saved(restore);
  };
  const previous = pendingSettings.get(id)?.done ?? Promise.resolve();
  const change = { ...request, skill, done: previous.then(save) };
  pendingSettings.set(id, change);
  return change.done;
};

const stateControls = (
  skill: SkillCatalogEntry,
  project: string,
  changed: (restore?: Restore) => void,
  failure: (cause: unknown, retry: Retry) => void,
) => {
  const pending = pendingSettings.get(settingId(project, skill));
  if (pending) pending.skill = skill;
  const group = el("fieldset", "mw-toggle-group skill-segments");
  group.append(el("legend", "skill-sr", skill.name + " · " + readText("workbench.settings-skills.usage")));
  group.disabled = !skill.availability.available && LOCKED.has(skill.availability.reason);
  for (const state of ["off", "auto", "manual"] as const) {
    const label = el("label", "mw-toggle");
    const radio = el("input", "", null, {
      type: "radio",
      name: "skill-state-" + skillKey(skill),
      value: state,
      checked: (pending?.key ? pending.state : skill.state) === state,
    });
    label.append(radio, el("span", "", readText(STATES[state])));
    const failed = (cause: unknown, key: string) => {
      for (const choice of group.querySelectorAll("input")) choice.checked = choice.value === skill.state;
      failure(cause, () => void set(key));
    };
    // On return, redraw the new controls and leave any later Undo alone.
    if (pending?.key && pending.state === state) {
      const key = pending.key;
      pending.saved = () => changed();
      pending.failed = cause => failed(cause, key);
    }
    const set = async (key: string) => {
      if (group.disabled || group.ariaBusy === "true") return;
      radio.checked = true;
      // Disabling the focused radio blurs it before the detail view can restore focus.
      group.ariaBusy = "true";
      const choices = group.querySelectorAll("input");
      for (const choice of choices) choice.disabled = choice !== radio;
      await writeSetting(project, skill, { state, key, saved: changed, failed: cause => failed(cause, key) });
      for (const choice of choices) choice.disabled = false;
      group.ariaBusy = null;
      group.disabled = !skill.availability.available && LOCKED.has(skill.availability.reason);
    };
    radio.addEventListener("change", () => void set(crypto.randomUUID()));
    group.append(label);
  }
  return group;
};

const facts = (skill: SkillCatalogEntry | SkillInstallPreview, list: readonly SkillSceneChoice[] = scenes) => {
  const dl = el("dl", "mw-facts");
  const fact = (label: string, text?: string) => {
    if (text) dl.append(el("dt", "", readText(label)), el("dd", "", text));
  };
  fact("workbench.settings-skills.for", forText(skill.applies_to, list));
  fact("workbench.settings-skills.local-agents-only", "native_only_reason" in skill ? skill.native_only_reason : undefined);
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
  if (!("ref" in skill) || !skill.availability.available || skill.state === "off") fact("workbench.settings-skills.start-of-the-text", skill.excerpt);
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
    const row = el("li", "mw-item mw-item--stack");
    const text = el("span");
    row.append(el("span", "mw-mark", "✦"), text);
    text.append(
      el(s.change === "removed" ? "del" : "strong", "", s.name),
      el("small", "", s.description),
      el("small", "", forText(s.applies_to, listScenes)),
    );
    if (s.runs_scripts) text.append(el("small", "", readText("workbench.settings-skills.runs-code")));
    if (s.connector_categories?.length) text.append(el("small", "", globalThis.format.list.text(s.connector_categories)));
    if (s.change) text.append(el("small", "", readText(CHANGE[s.change])));
    if (s.state === "manual" && s.change !== "removed")
      text.append(el("small", "", readText("workbench.settings-skills.manual-setting-is-kept")));
    const more = el("details", "mw-item__more");
    more.append(el("summary", "", readText("workbench.settings-skills.details")), facts(s, listScenes));
    row.append(more);
    list.append(row);
  }
  panel.append(list);
};

export const enable = async (panel: HTMLElement, project: string, pluginId: string, done: () => void) =>
  renderEnable(panel, project, pluginId, done, await api(project, "list"));

const renderEnable = (panel: HTMLElement, project: string, pluginId: string, done: () => void, data: SkillReplies["list"]) => {
  if (Array.isArray(data.scenes)) setScenes(data.scenes);
  const skills = data.skills.filter((s) => s.pack.plugin_id === pluginId);
  if (!skills.length) return done();
  panel.hidden = false;
  panel.replaceChildren(
    el(
      "h3",
      "",
      readText(
        project
          ? "workbench.settings-skills.choose-skills-for-this-project"
          : "workbench.settings-skills.choose-global-defaults",
      ),
    ),
    el("p", "settings-muted", readText("workbench.settings-skills.off-never-use-auto-let-ai-choose-manual")),
  );
  for (const s of skills) {
    const row = el("div", "skill-enable-row");
    const fail = el("div", "", null, { hidden: true });
    row.append(
      el("strong", "", s.name),
      el("p", "settings-muted", s.description),
      stateControls(
        s,
        project,
        () => {
          fail.hidden = true;
        },
        (cause, retry) => {
          showError(fail, cause, retry);
          fail.querySelector("p")!.prepend(readText("workbench.settings-skills.nothing-changed") + " ");
        },
      ),
      fail,
    );
    panel.append(row);
  }
  const footer = el("div", "skill-toolbar");
  footer.append(button("workbench.settings-skills.later", done, "ghost"), button("common.control.done", done, "primary"));
  panel.append(footer);
};

function renderImportResults(
  stage: HTMLElement, project: string, found: SkillImportPreview, submit: (selection: SkillImportConfirmRequest) => void,
) {
  const isProject = Boolean(project && project !== "personal");
  if (!found.candidates.length) {
    stage.append(el("p", "", readText("workbench.settings-skills.no-skills-found-in-this-source")));
    return;
  }
  stage.append(el("p", "settings-muted", readText("workbench.settings-skills.import-a-snapshot-later-changes-to-the-source")));
  const list = (Array.isArray(found.scenes) ? found.scenes : scenes).filter((row) => isProject || row.scope !== "project");
  const values = ["assistant", ...list.map((row) => row.scene), "both"];
  const addOptions = (select: HTMLSelectElement, selected: string, allowUnknown = false) => {
    for (const value of values) select.append(el("option", "", forText(value, list), { value, selected: value === selected }));
    if (allowUnknown && selected && !values.includes(selected)) {
      select.append(el("option", "", forText(selected, list), { value: selected, selected: true, disabled: true }));
    }
  };
  const allFor = el("select", "mw-select");
  allFor.setAttribute("aria-label", readText("workbench.settings-skills.for"));
  addOptions(allFor, found.applies_to);
  stage.append(allFor);

  const installed = Array.isArray(found.installed_skills) ? found.installed_skills : [];
  const choices: { c: SkillImportCandidate; check: HTMLInputElement; who: HTMLSelectElement }[] = [];
  for (const c of found.candidates) {
    const row = el("div", "skill-import-row");
    const label = el("label", "mw-check-row");
    const check = el("input", "", null, { type: "checkbox", checked: c.importable, disabled: !c.importable, value: c.skill_id });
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
    const who = el("select", "mw-select", null, { disabled: c.applies_to_from === "file" || !c.importable });
    who.setAttribute("aria-label", c.name + " · " + readText("workbench.settings-skills.for"));
    addOptions(who, c.applies_to || found.applies_to, c.applies_to_from === "file");
    row.append(who);
    if (c.reason) row.append(el("p", "settings-muted", c.reason));
    if (c.runs_scripts) row.append(el("small", "", readText("workbench.settings-skills.runs-code")));
    stage.append(row);
    choices.push({ c, check, who });
  }
  allFor.addEventListener("change", () => choices.forEach(({ who }) => { if (!who.disabled) who.value = allFor.value; }));

  const removedBox = el("div", "mw-alert mw-alert--warning", null, { hidden: true });
  removedBox.dataset.skImportRemoved = "";
  removedBox.setAttribute("role", "status");
  stage.append(removedBox);
  const confirm = button("workbench.settings-skills.agree-and-import", () => {
    const chosen = choices.filter(x => x.check.checked);
    submit({
      preview_id: found.preview_id, skill_ids: chosen.map(x => x.c.skill_id), scope: isProject ? "project" : "home",
      applies_to: chosen.filter(x => x.c.applies_to_from !== "file").map(x => ({ skill_id: x.c.skill_id, applies_to: x.who.value })),
    });
  }, "primary");
  confirm.dataset.skImportConfirm = "";
  const syncSelection = () => {
    const selected = new Set(choices.filter((x) => x.check.checked).map((x) => x.c.skill_id));
    const removed = installed.filter((item) => !selected.has(item.skill_id));
    removedBox.hidden = !removed.length;
    if (removed.length) {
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
    } else removedBox.replaceChildren();
    confirm.disabled = selected.size === 0;
  };
  for (const { check } of choices) check.addEventListener("change", syncSelection);
  syncSelection();
  stage.append(confirm);
}

export const importPanel = (panel: HTMLElement, project: string, reload: () => Promise<void>) => {
  panel.hidden = false;
  panel.replaceChildren(el("h2", "", readText("workbench.kit.find-local-skills")));
  const source = el("select", "mw-select");
  source.setAttribute("aria-label", readText("workbench.picker.source"));
  source.append(
    panel.closest("[data-kit-settings]")!.querySelector<HTMLTemplateElement>("[data-sk-import-sources]")!.content.cloneNode(true),
    el("option", "", readText("workbench.settings-skills.project-directory"), { value: "project_directory" }),
  );
  const stage = el("div"), fail = el("div", "", null, { hidden: true });
  const close = () => { panel.hidden = true; panel.replaceChildren(); };
  const cancel = button("common.control.cancel", close, "ghost");

  // The package is already installed. Retrying either read must not consume another preview.
  const installed = (pluginId: string) => {
    const scope = project === "personal" ? "" : project;
    const receipt = el("p", "mw-alert", readText("workbench.import.imported"), { role: "status" });
    const current = () => panel.contains(receipt);
    panel.replaceChildren(receipt, fail, cancel);
    let loaded = false, reading = false;
    const read = async () => {
      if (reading || !current()) return;
      reading = true;
      fail.hidden = true;
      try {
        if (!loaded) { await reload(); loaded = true; }
        if (!current()) return;
        const data = await api(scope, "list");
        if (current()) renderEnable(panel, scope, pluginId, close, data);
      } catch (cause) {
        if (!current()) return;
        showError(fail, cause, read);
        if (!stepOf(cause)) fail.append(button("common.control.retry", read));
      } finally { reading = false; }
    };
    void read();
  };

  let turn = 0;
  const scan = button("workbench.settings-skills.find-skills", async () => {
    const selected = source.value, mine = ++turn;
    cancel.textContent = readText("common.control.cancel");
    const current = () => mine === turn && selected === source.value && panel.contains(stage);
    scan.disabled = true;
    fail.hidden = true;
    stage.replaceChildren();
    try {
      let chosenSource: { kind: "runtime"; runtime_id: string } | { kind: "project_directory"; directory_id: string } = {
        kind: "runtime", runtime_id: selected,
      };
      if (selected === "project_directory") {
        const picked = await installApi(project, "skills/import/directory", {});
        if (!current() || picked.status === "cancelled") return;
        chosenSource = { kind: "project_directory", directory_id: picked.directory_id };
      }
      const found = await installApi(project, "skills/import/preview", { source: chosenSource });
      if (!current()) return;
      renderImportResults(stage, project, found, async selection => {
        if (!current() || source.disabled) return;
        source.disabled = scan.disabled = true;
        cancel.textContent = readText("common.control.close");
        for (const field of stage.querySelectorAll<HTMLInputElement>("input,select,button")) field.disabled = true;
        try {
          const result = await installApi(project, "skills/import/confirm", selection);
          if (current()) installed(result.plugin_id);
        } catch (cause) {
          if (!current()) return;
          source.disabled = scan.disabled = false;
          showError(fail, cause, () => { if (current()) scan.click(); });
        }
      });
    } catch (cause) {
      if (current()) showError(fail, cause);
    } finally {
      if (current()) scan.disabled = false;
    }
  });
  source.addEventListener("change", () => {
    turn++;
    stage.replaceChildren();
    fail.hidden = true;
    scan.disabled = false;
  });
  panel.append(source, scan, cancel, stage, fail);
};

// The page's own notice under the toolbar: 已保存, with 撤销 putting back the state it had.
interface SkillDetailHooks {
  notice: HTMLElement;
  redraw(): void;
  reload(): void;
}
// The page keeps its notice when a refreshed catalog replaces the detail's entry.
const shownSkill = new WeakMap<HTMLElement, { skill: SkillCatalogEntry; changed(): void }>();
const showSavedNotice = (
  { notice, reload }: SkillDetailHooks,
  skill: SkillCatalogEntry,
  project: string,
  restore: Restore,
) => {
  notice.hidden = false;
  notice.className = "mw-alert";
  notice.replaceChildren(el("p", "", readText("workbench.placement.saved")));
  const current = () => {
    const shown = shownSkill.get(notice);
    return shown && skillKey(shown.skill) === skillKey(skill) ? shown : undefined;
  };
  const undo = button("workbench.context-bus.undo", () => {
    const target = current();
    if (!target || notice.hidden || !notice.contains(undo)) return;
    undo.disabled = true;
    void writeSetting(project, target.skill, {
      state: restore,
      saved() {
        if (notice.contains(undo)) notice.hidden = true;
        current()?.changed();
      },
      failed(cause) {
        if (notice.hidden || !notice.contains(undo)) return;
        showError(notice, cause);
        // The setting may have changed again since this undo. Recheck without repeating the write.
        const check = button("common.recovery.check-result", () => {
          if (notice.hidden || !notice.contains(check)) return;
          notice.hidden = true;
          reload();
        });
        notice.append(check);
      },
    });
  });
  undo.dataset.skillUndo = undoVersion(skill);
  const actions = el("div", "mw-alert__actions");
  actions.append(undo);
  notice.append(actions);
};

// One Skill as 08 drew it, into box; redraw after its state changed, the notice saying so with undo.
export const detail = (
  box: HTMLElement,
  skill: SkillCatalogEntry,
  project: string,
  hooks: SkillDetailHooks,
) => {
  const header = el("header");
  const title = el("h3", "", skill.name, { tabIndex: -1 });
  const source = readText(
    skill.pack.scope === "home"
      ? "workbench.settings-skills.global-skill"
      : project === "personal"
        ? "workbench.settings-skills.personal-skill"
        : "workbench.settings-skills.project-skill",
  );
  header.append(
    title,
    el("p", "kit-source", [skill.pack.title, skill.pack.publisher_label].filter(Boolean).join(" · ")),
    el("p", "kit-description", skill.description),
    el(
      "p",
      "settings-muted",
      readText(
        !project
          ? "workbench.settings-skills.changes-global"
          : project === "personal"
            ? "workbench.settings-skills.changes-personal"
            : "workbench.settings-skills.changes-project",
        { source },
      ),
    ),
  );
  const failure = el("div", "", null, { hidden: true });
  const usage = el("div", "kit-skill-use");
  const changed = (restore?: Restore) => {
    // The kit can be cached offscreen. A replaced detail no longer shares its page's Undo.
    if (box.closest("[data-kit-settings]") !== hooks.notice.closest("[data-kit-settings]")) return;
    failure.hidden = true;
    hooks.redraw();
    if (restore) showSavedNotice(hooks, skill, project, restore);
  };
  const undo = hooks.notice.querySelector<HTMLElement>("[data-skill-undo]");
  if (undo && undo.dataset.skillUndo !== undoVersion(skill)) hooks.notice.hidden = true;
  shownSkill.set(hooks.notice, { skill, changed });
  usage.append(
    el("span", "", readText("workbench.settings-skills.usage"), { ariaHidden: "true" }),
    stateControls(skill, project, changed, (cause, retry) => showError(failure, cause, retry)),
  );
  const controls = el("div", "kit-reading-controls");
  box.append(header, usage, failure);
  if (!skill.availability.available) {
    const reason = el("div", "mw-alert");
    reason.setAttribute("role", "status");
    reason.append(
      el("p", "", readText(WHY[skill.availability.reason])),
      ...(skill.availability.detail ? [el("p", "settings-muted", skill.availability.detail)] : []),
    );
    if (skill.availability.reason === "connection_missing") {
      reason.append(
        el("a", "mw-btn mw-btn--link", readText("workbench.settings-skills.manage-connections"), {
          href: "/settings/connections" + (project ? "?project=" + encodeURIComponent(project) : ""),
        }),
      );
    }
    box.append(reason);
  }
  if (skill.state !== "off" && skill.availability.available) {
    const full = el("article", "skill-full-text", skill.excerpt);
    full.setAttribute("aria-label", readText("workbench.kit.skill-text"));
    const open = actionButton(readText("workbench.kit.source"));
    open.dataset.skBody = "";
    controls.append(open);
    const documentBody = el("section", "kit-skill-body");
    documentBody.append(el("h4", "", readText("workbench.kit.skill-text")), controls, full);
    box.append(documentBody);
    let raw = false, source: string | undefined;
    const show = () => {
      open.textContent = readText(raw ? "workbench.kit.preview" : "workbench.kit.source");
      if (source === undefined) return;
      if (raw) full.replaceChildren(el("pre", "skill-full-text", source));
      else void readMarkdown(full, skill.pack.authored_here ? source : stripSkillFrontmatter(source), skill.name);
    };
    const read = async () => {
      full.ariaBusy = "true";
      try {
        const result = (await api(project, "body", { refs: [skill.ref] })).results[0];
        if (!full.isConnected) return;
        if (!result?.ok) throw new Error(readText("workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the"));
        full.removeAttribute("role");
        full.className = "skill-full-text";
        source = result.body;
        show();
      } catch (cause) {
        if (full.isConnected) showError(full, cause, () => void read());
      } finally { full.ariaBusy = null; }
    };
    open.onclick = () => { raw = !raw; show(); };
    void read();
  } else box.append(controls);
  const info = el("details", "mw-disclosure kit-facts");
  info.append(el("summary", "", readText("workbench.kit.requirements")), facts(skill));
  box.append(info);
  const activity = box.querySelector(".kit-activity") ?? info;
  if (skill.enabled) {
    activity.append(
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
  }
  if (skill.last_used) {
    activity.append(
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
  }
  const nextStep: Record<string, string> = {
    plugin_disabled: "workbench.home-plugin-page.enable-plugin",
    resource_invalid: "workbench.settings-skills.reinstall",
  };
  (skill.availability.available ? info : box).append(
    el(
      "a",
      "mw-btn mw-btn--link",
      readText(
        !skill.availability.available && nextStep[skill.availability.reason]
          ? nextStep[skill.availability.reason]
          : "workbench.settings-skills.manage-package",
      ),
      { href: "/projects/" + encodeURIComponent(project || "personal") + "/settings/plugins" },
    ),
  );
  return title;
};
