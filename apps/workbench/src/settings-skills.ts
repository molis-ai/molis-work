/**
 * 08's Skill parts (docs/design/skill-packs): the three states, the facts, a package's Skills in an install review, choosing their states
 * after installing, importing from a local Agent, and one Skill's detail. The 「能力包」 page (settings-kit.ts) draws a Skill with
 * `detail`; the plugin install review with `preview` and `enable`.
 */
export const SKILL_SETTINGS_CLIENT_SCRIPT = String.raw`
(() => {
const readText = globalThis.t.text, el = (tag, cls, text) => { const n = document.createElement(tag); n.className = cls || ""; if (text != null) n.textContent = text; return n; };
const button = (text, fn, variant = "secondary") => { const n = el("button", "mw-btn mw-btn--" + variant + " mw-btn--sm", readText(text)); n.type = "button"; n.addEventListener("click", fn); return n; };
const projectScope = project => project && project !== "personal" ? project : "";
const api = (project, path, body = {}) => { const id = projectScope(project); return molisWorkRequest((id ? "/projects/" + encodeURIComponent(id) : "") + "/api/skills/" + path, { body }); };
const installApi = (project, path, body = {}) => molisWorkRequest("/projects/" + encodeURIComponent(project || "personal") + "/api/plugin-trust/" + path, { body });
const STATES = { off: "workbench.skill-picks.state-off", auto: "workbench.skill-picks.state-auto", manual: "workbench.skill-picks.state-manual" };
let scenes = [];
const setScenes = next => { scenes = Array.isArray(next) ? next.slice() : []; };
const forText = (value, list = scenes) => value === "assistant" ? readText("workbench.common.assistant") : value === "agent" ? readText("workbench.settings-skills.agent")
  : value === "both" ? (list.length ? readText("workbench.settings-skills.assistant-and-plugins", { list: globalThis.listArg(list.map(row => row.name)) }) : readText("workbench.common.assistant"))
  : list.find(row => row.scene === value)?.name || value;
const WHY = { plugin_disabled: "workbench.settings-skills.the-plugin-is-disabled-your-settings-will-apply", resource_invalid: "workbench.settings-skills.the-skill-or-its-files-are-missing-reinstall", requires_unmet: "workbench.settings-skills.a-required-capability-is-unavailable", connection_missing: "workbench.settings-skills.connect-the-required-service-first", native_only: "workbench.settings-skills.this-skill-requires-a-local-agent", not_applicable: "workbench.settings-skills.not-applicable-to-the-current-execution-mode" };
const LOCKED = new Set(["plugin_disabled", "resource_invalid"]);
const key = s => s.ref.install_id + "/" + s.ref.skill_id;
const error = (box, failure, retry) => { box.hidden = false; box.className = "mw-alert"; box.setAttribute("role", "alert"); box.replaceChildren(el("p", "", failure?.message || String(failure))); if (retry) { const actions = el("div", "mw-alert__actions"); actions.append(button("common.control.retry", retry)); box.append(actions); } };
const stateControls = (skill, project, changed, failure, compact = false) => {
const group = el("fieldset", compact ? "skill-segments" : "mw-radio-group"); const legend = el("legend", "skill-sr", skill.name + " · " + readText("workbench.settings-skills.usage")); group.append(legend);
group.disabled = !skill.availability.available && LOCKED.has(skill.availability.reason);
for (const state of ["off", "auto", "manual"]) {
const label = el("label", "mw-check-row"), radio = el("input"); radio.type = "radio"; radio.name = "skill-state-" + key(skill); radio.value = state; radio.checked = skill.state === state;
label.append(radio, el("span", "", readText(STATES[state]))); if (!compact) label.append(el("small", "settings-muted", readText(state === "off" ? "workbench.settings-skills.never-use-this-skill" : state === "auto" ? "workbench.settings-skills.let-ai-choose-when-it-applies" : "workbench.settings-skills.use-only-when-you-name-it")));
radio.addEventListener("change", async () => { const was = skill.state, restore = skill.local_state ?? "inherit", scopeId = projectScope(project); group.disabled = true;
try { const next = await api(scopeId, "set", { scope: scopeId ? "project" : "home", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state }); Object.assign(skill, next, { enabled: next.enabled, local_state: next.local_state }); changed(next, restore, true); }
catch (cause) { radio.checked = false; group.querySelector('input[value="' + was + '"]').checked = true; failure(new Error(readText("workbench.settings-skills.nothing-changed") + (cause && cause.message ? " " + cause.message : "")), () => { radio.click(); }); }
finally { group.disabled = !skill.availability.available && LOCKED.has(skill.availability.reason); }
}); group.append(label);
} return group;
};
const facts = (skill, list = scenes) => {
const dl = el("dl", "mw-facts"), fact = (label, text) => { if (text) dl.append(el("dt", "", readText(label)), el("dd", "", text)); };
fact("workbench.settings-skills.for", forText(skill.applies_to, list)); fact("workbench.settings-skills.local-agents-only", skill.native_only_reason); fact("workbench.settings-skills.when-to-use", skill.when_to_use); fact("workbench.settings-skills.when-not-to-use", skill.when_not_to_use); fact("workbench.settings-skills.tools-declared-not-granted", globalThis.format.list.text(skill.tools) || readText("workbench.settings-skills.no-declared-tools"));
fact("workbench.settings-skills.connector-categories", globalThis.format.list.text(skill.connector_categories || []));
fact("workbench.settings-skills.included-files", skill.resources.map(r => r.path + " · " + r.bytes + " B" + (r.role === "script" ? " · " + readText("workbench.settings-skills.runs-code") : "")).join("\n") || readText("workbench.settings-skills.no-included-files"));
fact("workbench.settings-skills.start-of-the-text", skill.excerpt); return dl;
};
const preview = (panel, skills, previewScenes) => { if (!skills?.length) return;
const listScenes = Array.isArray(previewScenes) ? previewScenes : scenes;
panel.append(el("h3", "", readText("workbench.settings-skills.skills-in-this-package"))); const list = el("ul", "mw-items");
for (const s of skills) { const row = el("li", "mw-item mw-item--stack"), text = el("span"); row.append(el("span", "mw-mark", "✦"), text); const name = el(s.change === "removed" ? "del" : "strong", "", s.name); text.append(name, el("small", "", s.description), el("small", "", forText(s.applies_to, listScenes)));
const CHANGE = { added: "workbench.settings.add", body_changed: "workbench.settings-skills.body-changed", resources_changed: "workbench.settings-skills.files-changed", removed: "workbench.settings-skills.will-be-removed" };
if (s.runs_scripts) text.append(el("small", "", readText("workbench.settings-skills.runs-code"))); if (s.connector_categories?.length) text.append(el("small", "", globalThis.format.list.text(s.connector_categories))); if (s.change) text.append(el("small", "", readText(CHANGE[s.change]))); if (s.state === "manual" && s.change !== "removed") text.append(el("small", "", readText("workbench.settings-skills.manual-setting-is-kept")));
const detail = el("details", "mw-item__more"), summary = el("summary", "", readText("workbench.settings-skills.details")); detail.append(summary, facts(s, listScenes)); row.append(detail); list.append(row); } panel.append(list);
};
const enable = async (panel, project, pluginId, done) => {
const scopeId = projectScope(project);
const data = await api(scopeId, "list"); if (Array.isArray(data.scenes)) setScenes(data.scenes);
const skills = data.skills.filter(s => s.pack.plugin_id === pluginId); if (!skills.length) { done(); return; }
panel.hidden = false; panel.replaceChildren(el("h3", "", readText(scopeId ? "workbench.settings-skills.choose-skills-for-this-project" : "workbench.settings-skills.choose-skills-for-your-personal-space")), el("p", "settings-muted", readText("workbench.settings-skills.off-never-use-auto-let-ai-choose-manual")));
for (const s of skills) { const row = el("div", "skill-enable-row"), fail = el("div"); fail.hidden = true; row.append(el("strong", "", s.name), el("p", "settings-muted", s.description), stateControls(s, scopeId, () => { fail.hidden = true; }, (cause, retry) => error(fail, cause, retry), true), fail); panel.append(row); }
const footer = el("div", "skill-toolbar"); footer.append(button("workbench.settings-skills.later", done, "ghost"), button("workbench.computer-record.completed", done, "primary")); panel.append(footer);
};
const formatBytes = bytes => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? (bytes / 1024).toFixed(bytes < 10240 ? 1 : 0) + " KB" : (bytes / 1048576).toFixed(1) + " MB";
const importPanel = (panel, project, reload) => {
panel.hidden = false; panel.replaceChildren(el("h2", "", readText("workbench.characters.import-local")));
const source = el("select", "mw-select"); source.setAttribute("aria-label", readText("workbench.picker.source")); source.append(panel.closest("[data-kit-settings]").querySelector("[data-sk-import-sources]").content.cloneNode(true));
const directory = el("option", "", readText("workbench.settings-skills.project-directory")); directory.value = "project_directory"; source.append(directory);
const stage = el("div"), fail = el("div"); fail.hidden = true;
const isProject = Boolean(project && project !== "personal");
const close = () => { panel.hidden = true; panel.replaceChildren(); };
const scan = button("workbench.settings-skills.find-skills", async () => { scan.disabled = true; fail.hidden = true;
try { stage.replaceChildren();
let chosenSource = { kind: "runtime", runtime_id: source.value };
if (source.value === "project_directory") { const picked = await installApi(project, "skills/import/directory", {}); if (picked.status === "cancelled") return; chosenSource = { kind: "project_directory", directory_id: picked.directory_id }; }
const found = await installApi(project, "skills/import/preview", { source: chosenSource }); stage.replaceChildren();
if (!found.candidates.length) { stage.append(el("p", "", readText("workbench.settings-skills.no-skills-found-in-this-source"))); return; }
stage.append(el("p", "settings-muted", readText("workbench.settings-skills.import-a-snapshot-later-changes-to-the-source")));
const list = (Array.isArray(found.scenes) ? found.scenes : scenes).filter(row => isProject || row.scope !== "project");
const values = ["assistant", ...list.map(row => row.scene), "both"];
const allFor = el("select", "mw-select"); allFor.setAttribute("aria-label", readText("workbench.settings-skills.for")); const addOptions = (select, selected, allowUnknown = false) => { for (const value of values) { const option = el("option", "", forText(value, list)); option.value = value; option.selected = value === selected; select.append(option); } if (allowUnknown && selected && !values.includes(selected)) { const extra = el("option", "", forText(selected, list)); extra.value = selected; extra.selected = true; extra.disabled = true; select.append(extra); } }; addOptions(allFor, found.applies_to); stage.append(allFor);
const installed = Array.isArray(found.installed_skills) ? found.installed_skills : [];
const choices = [];
for (const c of found.candidates) {
const row = el("div", "skill-import-row"), label = el("label", "mw-check-row"), check = el("input");
check.type = "checkbox"; check.checked = c.importable; check.disabled = !c.importable; check.value = c.skill_id;
const badge = el("span", "mw-badge mw-badge--" + (c.change === "upgrade" ? "info" : "success"), readText(c.change === "upgrade" ? "workbench.settings-skills.import-change-upgrade" : "workbench.settings-skills.import-change-new"));
badge.dataset.skImportChange = c.change;
label.append(check, el("strong", "", c.name), badge);
const meta = el("p", "settings-muted", readText("workbench.settings-skills.import-files-size", { count: c.file_count, size: formatBytes(c.bytes) }));
meta.dataset.skImportMeta = "";
row.append(label, meta, el("p", "settings-muted", c.description));
const who = el("select", "mw-select"); who.setAttribute("aria-label", c.name + " · " + readText("workbench.settings-skills.for"));
addOptions(who, c.applies_to || found.applies_to, c.applies_to_from === "file"); who.disabled = c.applies_to_from === "file" || !c.importable;
row.append(who);
if (c.reason) row.append(el("p", "settings-muted", c.reason));
if (c.runs_scripts) row.append(el("small", "", readText("workbench.settings-skills.runs-code")));
stage.append(row); choices.push({ c, check, who });
}
allFor.addEventListener("change", () => choices.forEach(({ who }) => { if (!who.disabled) who.value = allFor.value; }));
const removedBox = el("div", "mw-alert mw-alert--warning"); removedBox.dataset.skImportRemoved = ""; removedBox.setAttribute("role", "status"); removedBox.hidden = true;
stage.append(removedBox);
let submitted = false;
const confirm = button("workbench.settings-skills.agree-and-import", async () => { submitted = true; confirm.disabled = true; fail.hidden = true;
try { const chosen = choices.filter(x => x.check.checked); const result = await installApi(project, "skills/import/confirm", { preview_id: found.preview_id, skill_ids: chosen.map(x => x.c.skill_id), scope: isProject ? "project" : "home", applies_to: chosen.filter(x => x.c.applies_to_from !== "file").map(x => ({ skill_id: x.c.skill_id, applies_to: x.who.value })) }); await reload(); await enable(panel, project, result.plugin_id, close); }
catch (cause) { error(fail, cause, () => scan.click()); }
}, "primary");
confirm.dataset.skImportConfirm = "";
const syncSelection = () => {
const selected = new Set(choices.filter(x => x.check.checked).map(x => x.c.skill_id));
const removed = installed.filter(item => !selected.has(item.skill_id));
if (removed.length) {
removedBox.hidden = false;
const removedList = el("ul", "mw-items");
for (const item of removed) { const li = el("li", "", item.name); li.dataset.skImportRemovedId = item.skill_id; removedList.append(li); }
removedBox.replaceChildren(el("strong", "", readText("workbench.settings-skills.import-will-remove-title", { count: removed.length })), el("p", "settings-muted", readText("workbench.settings-skills.import-will-remove-note")), removedList);
} else {
removedBox.hidden = true;
removedBox.replaceChildren();
}
confirm.disabled = submitted || selected.size === 0;
};
for (const { check } of choices) check.addEventListener("change", syncSelection);
syncSelection();
stage.append(confirm);
} catch (cause) { error(fail, cause); } finally { scan.disabled = false; }
}); panel.append(source, scan, button("common.control.cancel", close, "ghost"), stage, fail);
};
// The page's own notice under the toolbar: 已保存, with 撤销 putting back the state it had.
const saved = (notice, skill, project, restore, redraw) => {
notice.hidden = false; notice.className = "mw-alert"; notice.replaceChildren(el("p", "", readText("workbench.placement.saved")));
const undo = button("workbench.context-bus.undo", async () => { undo.disabled = true; const scopeId = projectScope(project); try { const next = await api(scopeId, "set", { scope: scopeId ? "project" : "home", install_id: skill.ref.install_id, skill_id: skill.ref.skill_id, state: restore }); Object.assign(skill, next, { enabled: next.enabled, local_state: next.local_state }); notice.hidden = true; redraw(); } catch (cause) { error(notice, cause, redraw); } });
const actions = el("div", "mw-alert__actions"); actions.append(undo); notice.append(actions);
};
// One Skill as 08 drew it, into box; redraw after its state changed, the notice saying so with undo.
const detail = (box, skill, project, { notice, redraw }) => {
const header = el("header"), title = el("h3", "", skill.name); title.tabIndex = -1; header.append(title, el("p", "", skill.description), el("p", "settings-muted", [skill.pack.title, skill.pack.publisher_label].filter(Boolean).join(" · ")), el("p", "settings-muted", readText(skill.pack.scope === "home" ? "workbench.index.personal-space" : "workbench.settings-skills.current-project")));
const failure = el("div"); failure.hidden = true;
box.append(header, stateControls(skill, project, (_, restore, committed) => { failure.hidden = true; redraw(); if (committed) saved(notice, skill, project, restore, redraw); }, (cause, retry) => error(failure, cause, retry)), failure);
if (!skill.availability.available) { const reason = el("div", "mw-alert"); reason.setAttribute("role", "status"); reason.append(el("p", "", readText(WHY[skill.availability.reason])), ...(skill.availability.detail ? [el("p", "settings-muted", skill.availability.detail)] : [])); if (skill.availability.reason === "connection_missing") { const scopeId = projectScope(project); const connect = el("a", "mw-btn mw-btn--link", readText("workbench.settings-skills.manage-connections")); connect.href = "/settings/connections" + (scopeId ? "?project=" + encodeURIComponent(scopeId) : ""); reason.append(connect); } box.append(reason); }
box.append(facts(skill));
if (skill.state !== "off" && skill.availability.available) {
const full = el("div"), open = button("workbench.settings-skills.read-full-text", async () => { open.disabled = true; try { const result = (await api(project, "body", { refs: [skill.ref] })).results[0]; if (!result.ok) throw new Error(readText("workbench.settings-skills.the-skill-version-or-setting-changed-refresh-the")); full.replaceChildren(el("pre", "skill-full-text", result.body)); } catch (cause) { error(full, cause, redraw); open.disabled = false; } }, "link"); open.dataset.skBody = ""; box.append(open, full);
}
if (skill.enabled) box.append(el("p", "settings-muted", readText("workbench.settings-skills.enabled") + " · " + globalThis.format.date(skill.enabled.at, "date") + " · " + skill.enabled.by + " · " + readText(skill.enabled.scope === "home" ? "workbench.settings-navigation.scope-global" : "workbench.settings-navigation.scope-project")));
if (skill.last_used) box.append(el("p", "mw-list-detail__used", readText("workbench.settings-skills.last-used") + " · " + globalThis.format.date(skill.last_used.at, "datetime") + " · " + forText(skill.last_used.caller)));
const nextStep = { plugin_disabled: "workbench.home-plugin-page.enable-plugin", resource_invalid: "workbench.settings-skills.reinstall" };
const link = el("a", "mw-btn mw-btn--link", readText(nextStep[skill.availability.reason] ? nextStep[skill.availability.reason] : "workbench.settings-skills.manage-package")); link.href = "/projects/" + encodeURIComponent(project || "personal") + "/settings/plugins"; box.append(link);
return title;
};
globalThis.molisSkillUI = { setScenes, preview, enable, importPanel, detail };
})();
`;
