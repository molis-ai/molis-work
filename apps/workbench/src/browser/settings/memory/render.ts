import type { MemoryChangeRequest, MemoryConsumer, MemoryManagementItem, MemoryPair, MemoryPrefsChange } from "@molis-ai/molis-work-contracts/services/memory";
import { dispatch, historyPanel, itemEditor, mutation, openEditor, placeRows, renewalEditor, run, textEditor } from "./editors.js";
import {
  actorText,
  button,
  CHANGE,
  day,
  el,
  expiryText,
  FORMAL_KIND,
  KIND,
  memoryBase,
  memoryLabels,
  newCommand,
  paintNavigation,
  paintSelection,
  PREFERENCE_SOURCE,
  readText,
  REASON,
  SOURCE,
  STATE,
  type MemoryData,
  type MemoryPage,
} from "./model.js";

type Toggle = "form" | "auto" | "auto_merge" | "learn_from_work" | "learn_from_ui";
const preferencePath = (box: HTMLInputElement) => {
  const [key, consumer] = box.dataset.memoryPref!.split(".");
  return key === "consumers" ? { consumer: consumer as MemoryConsumer } : { toggle: key as Toggle };
};
export function bindPreferences(page: MemoryPage) {
  const { state, api, root, part } = page;
  const save = (patch: MemoryPrefsChange | null) =>
    run(page, async () => { Object.assign(state.data!, await api.savePreference(state.data!.preference_setting!, state.scope, patch)); }, "workbench.settings-memory.saved");
  part("preference-inherit").addEventListener("click", () => save(null));
  root.querySelectorAll<HTMLInputElement>("[data-memory-pref]").forEach((box) => {
    const path = preferencePath(box);
    box.addEventListener("change", () => save(path.consumer ? { consumers: { [path.consumer]: box.checked } } : { [path.toggle!]: box.checked }));
  });
}
function paintPrefs({ root, part, state }: MemoryPage, data: MemoryData) {
  const { prefs, preference_setting: setting } = data;
  part("preference-source").textContent = setting ? readText("workbench.settings-memory.value-source", { source: readText(PREFERENCE_SOURCE[setting.source]) }) : "";
  part("preference-inherit").hidden = !setting || !Object.hasOwn(setting.layers, state.scope);
  root.querySelectorAll<HTMLInputElement>("[data-memory-pref]").forEach((box) => {
    const path = preferencePath(box);
    box.checked = Boolean(path.consumer ? prefs?.consumers[path.consumer] : prefs?.[path.toggle!]);
    box.disabled = false;
  });
  const askRow = root.querySelector("[data-memory-pref-ask]");
  if (!askRow) return;
  askRow.setAttribute("aria-disabled", String(!prefs?.form));
  askRow.classList.toggle("is-off", !prefs?.form);
  askRow.querySelector("[data-memory-pref-ask-value]")!.textContent = readText(prefs?.form ? "workbench.settings-memory.always" : "workbench.settings-memory.not-in-effect");
  askRow.querySelector("[data-memory-pref-ask-copy]")!.textContent = readText(
    prefs?.form ? "workbench.settings-memory.when-say-now-remember-kept-once-told-where" : "workbench.settings-memory.allow-remembering-off-ask-keeps-nothing",
  );
}

function shown<T extends Element>(element: T | undefined) {
  if (!element?.isConnected || !element.getClientRects().length || element.closest("[hidden]")) return null;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (!(ancestor instanceof HTMLDetailsElement) || ancestor.open) continue;
    if (![...ancestor.children].find((child) => child.tagName === "SUMMARY")?.contains(element)) return null;
  }
  return element;
}
function focusBack(page: MemoryPage, trigger: HTMLElement) {
  if (document.querySelector("dialog[open]")) return;
  const current = document.activeElement;
  if (current instanceof Element && current !== document.body && current !== document.documentElement && current !== trigger && shown(current)) return;
  (shown(trigger) || page.part("add"))?.focus({ preventScroll: true });
}

type Project = { project_id: string; display_name: string };
function moveIntoProject(page: MemoryPage, item: MemoryManagementItem, trigger: HTMLElement) {
  const { root, fail } = page;
  const projectChoices: Project[] = (() => {
    try { return JSON.parse(root.dataset.memoryProjects || "[]"); } catch { return []; }
  })();
  if (!projectChoices.length) return fail(new Error(readText("workbench.settings-memory.no-project-to-move-into")));
  const dialog = el("dialog", "mw-dialog memory-confirm memory-project-picker");
  dialog.dataset.slot = "dialog";
  const titleId = "memory-project-" + Date.now().toString(36);
  dialog.setAttribute("aria-labelledby", titleId);
  const form = el("form", "mw-form mw-dialog__shell", null, { method: "dialog" });
  const header = el("header", "mw-form__header");
  const heading = el("div");
  heading.append(el("h2", "", readText("workbench.settings-memory.move-into-which-project"), { id: titleId }), el("p", "", readText("workbench.settings-memory.after-moving-used-only-in-that-project")));
  header.append(heading);
  const list = el("div", "memory-project-choices");
  let chosen: Project | undefined;
  projectChoices.forEach((choice) => {
    const option = button(choice.display_name, "mw-btn--secondary");
    option.className = "mw-btn mw-btn--secondary mw-btn--md";
    option.addEventListener("click", () => { chosen = choice; dialog.close(); });
    list.append(option);
  });
  const footer = el("footer", "mw-form__footer");
  const cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  cancel.className = "mw-btn mw-btn--ghost mw-btn--md";
  cancel.addEventListener("click", () => dialog.close());
  footer.append(cancel);
  form.append(header, list, footer);
  dialog.append(form);
  dialog.addEventListener("click", (event) => { if (event.target === dialog) dialog.close(); });
  dialog.addEventListener("close", () => {
    dialog.remove();
    focusBack(page, trigger);
    if (!chosen) return;
    const command = newCommand(page.state.data, ["/change", { action: "move", to: "project", memory_id: item.memory_id, expected_version: item.version }], memoryBase(chosen.project_id));
    void run(page, () => dispatch(page, command), "workbench.settings-memory.moved-2");
  });
  root.append(dialog);
  dialog.showModal();
  list.querySelector("button")?.focus();
}

function paintItems(page: MemoryPage) {
  const { state, part, api, fail } = page;
  const { data, selected, scope, session, project } = state;
  if (!data) return;
  const { classificationText, appliesText } = memoryLabels(state);
  const list = part("list");
  paintSelection(page);
  const items = (data.items || []).filter((item) => item.scope === scope || (scope === "project" && item.scope === "character"));
  if (!items.length) {
    placeRows(list, [el("li", "memory-empty settings-muted", readText(data.exhausted ? "workbench.settings-memory.no-memories-match" : "workbench.settings-memory.search-not-finished-continue-check-more-memories"))]);
    return;
  }
  placeRows(list, items.map((item) => {
    const row = el("li", "memory-row" + (item.state !== "active" ? " is-off" : ""));
    const submit = mutation(page);
    const change = (values: Omit<MemoryChangeRequest, "memory_id" | "expected_version">) => submit("/change", { ...values, memory_id: item.memory_id, expected_version: item.version });
    row.dataset.memoryId = item.memory_id;
    const choice = el("input", "", null, { type: "checkbox", hidden: Boolean(session), checked: selected.has(item.memory_id) });
    choice.dataset.memorySelect = "";
    choice.setAttribute("aria-label", readText("workbench.settings-memory.select-memory-named", { text: item.text }));
    choice.addEventListener("change", () => {
      if (choice.checked) selected.set(item.memory_id, item.version);
      else selected.delete(item.memory_id);
      paintSelection(page);
    });
    const copy = el("div", "memory-row-copy");
    const heading = el("label", "memory-toolbar");
    const position = el("span", "settings-muted", null, { hidden: true });
    position.dataset.memorySelectionIndex = "";
    heading.append(choice, position, el("strong", "memory-text", item.text));
    copy.append(heading);
    const meta = el("div", "memory-meta");
    meta.append(
      el("span", "memory-tag", readText(FORMAL_KIND[item.kind] ? FORMAL_KIND[item.kind] : "common.text.unavailable")),
      el("span", "memory-tag", classificationText(item.classification)),
      el("span", "", readText("workbench.settings-memory.valid-until-named", { value: expiryText(item.expires_at) })),
    );
    if (item.expired) meta.append(el("span", "memory-tag memory-tag--state", readText("workbench.settings-memory.expired-2")));
    if (item.scope === "character") meta.append(el("span", "memory-tag memory-tag--character", readText("workbench.settings-memory.role-named", { title: item.character_title || readText("workbench.settings-memory.actor-agent") })));
    if (item.plugin_id) meta.append(el("span", "memory-tag", readText("workbench.settings-memory.plugins-n", { name: readText("workbench.settings-memory.src-plugin-generic") })));
    meta.append(el("span", "memory-tag memory-tag--" + item.source, readText("workbench.settings-memory.source-at", { source: readText(SOURCE[item.source] ? SOURCE[item.source] : "common.text.unavailable"), at: day(item.created_at) })));
    if (item.state !== "active") {
      const status = el("span", "memory-tag memory-tag--state", readText(STATE[item.state]) + (item.state_reason && REASON[item.state_reason] ? " · " + readText(REASON[item.state_reason]) : ""));
      status.dataset.mwState = item.state;
      meta.append(status);
    }
    meta.append(
      el("span", "", readText("workbench.settings-memory.applies-named", { value: appliesText(item.applies, item.scope, item.classification) })),
      el("span", "", item.last_used ? readText("workbench.settings-memory.last-referenced-turn-named", { title: item.last_used.title }) + " · " + day(item.last_used.at) : readText("workbench.settings-memory.no-confirmed-reference")),
    );
    const origin = el("details", "memory-origin");
    origin.append(el("summary", "", readText("workbench.settings-memory.provenance")), el("p", "", item.origin));
    copy.append(meta, origin);
    const actions = el("div", "memory-actions");
    if (session && item.classification?.lifecycle !== "session") {
      const elsewhere = el("a", "mw-btn mw-btn--ghost mw-btn--sm", readText(item.project_id ? "workbench.settings-memory.manage-in-project" : "workbench.settings-memory.manage-in-personal"), {
        href: (item.project_id ? "/projects/" + encodeURIComponent(item.project_id) : "") + "/settings/memory",
      });
      elsewhere.dataset.memoryManageElsewhere = "";
      actions.append(elsewhere);
      row.append(copy, actions);
      return row;
    }
    const edit = button(readText("workbench.settings-memory.edit"), "mw-btn--ghost", readText("workbench.settings-memory.edit-named", { text: item.text }));
    edit.addEventListener("click", () => openEditor(page, row, (editor) => itemEditor(page, editor, item)));
    const toggleLabel = readText(item.state === "disabled" ? "workbench.settings-memory.switch" : "workbench.settings-memory.switch-off");
    const toggle = button(toggleLabel, "mw-btn--ghost", readText("workbench.settings-memory.toggle-named", { label: toggleLabel, text: item.text }));
    toggle.addEventListener("click", () => run(page, () => change({ action: item.state === "active" ? "disable" : "enable" }), item.state === "active" ? "workbench.settings-memory.switched-off-will-not-be-used" : "workbench.settings-memory.switched"));
    const more = el("details", "memory-more mw-menu-host");
    const summary = el("summary", "mw-btn mw-btn--ghost mw-btn--sm", "⋯");
    summary.setAttribute("aria-label", readText("workbench.settings-memory.more-named", { text: item.text }));
    const menu = el("div", "memory-menu mw-menu");
    const menuItem = (text: string, handler: () => void, danger?: boolean) => {
      const node = el("button", "mw-menu__item" + (danger ? " mw-menu__item--danger" : ""), text, { type: "button" });
      node.addEventListener("click", () => { more.open = false; handler(); });
      menu.append(node);
    };
    if (item.scope !== "character" && !item.plugin_id)
      menuItem(readText(item.scope === "project" ? "workbench.settings-memory.make-personal" : "workbench.settings-memory.make-project-memory"), () => {
        if (item.scope === "personal" && !project) return moveIntoProject(page, item, summary);
        run(page, () => change({ action: "move", to: item.scope === "project" ? "personal" : "project" }), "workbench.settings-memory.moved-2");
      });
    if (item.expired && item.expires_at && item.classification?.lifecycle !== "session")
      menuItem(readText("workbench.settings-memory.renew-expiry"), () => openEditor(page, row, (editor) => renewalEditor(page, editor, item)));
    menuItem(readText("workbench.settings-memory.history"), () => historyPanel(page, item, copy));
    if (item.scope === "project" && project)
      menuItem(readText("workbench.settings-memory.promote-project-guidance"), async () => {
        try { window.location.assign(await api.guidanceUrl(item.memory_id, item.version)); } catch (failure) { fail(failure); }
      });
    menuItem(readText("workbench.settings-memory.delete"), async () => {
      await run(page, () => change({ action: "remove" }), "workbench.settings-memory.deleted");
      focusBack(page, summary);
    }, true);
    more.append(summary, menu);
    actions.append(edit, toggle, more);
    row.append(copy, actions);
    return row;
  }));
}

function fillScenes({ root }: MemoryPage, data: MemoryData) {
  for (const select of root.querySelectorAll<HTMLSelectElement>('[data-memory-filter="scene"]')) {
    const before = [...select.options].find((option) => option.value === "assistant") || null;
    for (const { scene, name } of data.scenes || []) {
      if (![...select.options].some((option) => option.value === scene)) select.insertBefore(el("option", "", name, { value: scene }), before);
    }
  }
}

function paintSummary({ part, state }: MemoryPage, data: MemoryData) {
  const { scope, session } = state;
  const { sceneText } = memoryLabels(state);
  const ownerBox = part("session-owner");
  if (ownerBox && session && data.session_owner) {
    const owner = data.session_owner;
    ownerBox.textContent =
      owner.kind === "assistant"
        ? readText("workbench.settings-memory.session-owner-assistant")
        : readText("workbench.settings-memory.session-owner-plugin", { owner: owner.title || owner.plugin_id || "", scene: sceneText(owner.kind) });
    ownerBox.dataset.memorySessionScene = owner.kind || "";
    ownerBox.dataset.memorySessionPlugin = owner.plugin_id || "";
    ownerBox.dataset.memorySessionProvider = owner.provider_id || "";
    ownerBox.hidden = false;
  } else if (ownerBox) ownerBox.hidden = true;
  const parts = [
    data.total.kind === "exact"
      ? readText(scope === "project" ? "workbench.settings-memory.project-count" : "workbench.settings-memory.personal-count", { count: data.total.value })
      : readText(scope === "project" ? "workbench.settings-memory.project-memory" : "workbench.settings-memory.personal-memories") + " · " + readText("workbench.settings-memory.total-unknown"),
  ];
  if (!data.candidates) parts.push(readText("workbench.assistant-island.memory-candidates-unavailable"));
  else if (data.candidates.length) parts.push(data.candidates.length + " " + readText("workbench.settings-memory.waiting-2"));
  part("summary").textContent = parts.join(" · ");
}

function paintChanges(page: MemoryPage, data: MemoryData) {
  const list = page.part("changes");
  const changes = (data.changes || []).filter((change) => change.by !== "person" || change.work).slice(0, 6);
  page.part("changes-section").hidden = !changes.length;
  list.replaceChildren();
  changes.forEach((change) => {
    const row = el("li", "memory-change" + (change.state === "undone" ? " is-undone" : ""));
    const copy = el("div", "memory-change-copy");
    const head =
      change.state === "undone" && !change.text && !change.text_expired && !change.text_unreadable
        ? readText("workbench.settings-memory.undone-deleted-memory")
        : change.text
          ? readText("workbench.settings-memory.change-named", { change: readText(CHANGE[change.kind] ? CHANGE[change.kind] : "common.text.unavailable"), text: change.text })
          : readText(CHANGE[change.kind] ? CHANGE[change.kind] : "common.text.unavailable") +
            (change.moved_to
              ? " · " + readText(change.moved_to === "personal" ? "workbench.settings-memory.moved-to-personal" : "workbench.settings-memory.moved-to-project")
              : change.memory_id && change.kind !== "removed"
                ? " · " + readText(change.text_expired ? "workbench.settings-memory.changed-since-its-text-not-kept" : change.text_unreadable ? "common.text.unavailable" : "workbench.settings-memory.since-deleted-its-text-not-kept")
                : "");
    copy.append(el("strong", "", head));
    const meta = [
      day(change.at),
      actorText(change.by),
      change.undone_by ? readText("workbench.settings-memory.undone-by", { actor: actorText(change.undone_by) }) : "",
      change.rule,
      change.reason,
      change.work ? readText("workbench.settings-memory.work-named", { title: change.work.title }) : "",
    ].filter(Boolean).join(" · ");
    if (meta) copy.append(el("span", "settings-muted", meta));
    row.append(copy);
    if (change.undoable && change.state === "active") {
      const undo = button(readText("workbench.settings-memory.undo"), "mw-btn--secondary", readText("workbench.settings-memory.undo-named", { text: change.text || "" }));
      const revert = mutation(page);
      undo.addEventListener("click", () => run(page, () => revert(`/changes/${encodeURIComponent(change.change_id)}/undo`, {}), "workbench.settings-memory.undo-done"));
      row.append(undo);
    }
    list.append(row);
  });
  paintSelection(page);
}

function unreadCandidates(page: MemoryPage) {
  const row = el("li", "memory-row");
  const retry = button(readText("common.control.retry"), "mw-btn--secondary");
  retry.addEventListener("click", () => run(page, async () => {}));
  row.append(el("span", "memory-row-copy settings-muted", readText("workbench.assistant-island.memory-candidates-unavailable")), retry);
  return row;
}
function paintCandidates(page: MemoryPage, data: MemoryData) {
  const list = page.part("candidates");
  placeRows(list, !data.candidates ? [unreadCandidates(page)] : data.candidates.map((candidate) => {
    const row = el("li", "memory-row memory-row--candidate");
    row.dataset.memoryCandidateId = candidate.candidate_id;
    const submit = mutation(page);
    const decide = (action: "accept" | "discard") =>
      submit(`/candidates/${encodeURIComponent(candidate.candidate_id)}/${action}`, { expected_version: candidate.version });
    const copy = el("div", "memory-row-copy");
    const meta = el("div", "memory-meta");
    meta.append(el("span", "memory-tag", readText(KIND[candidate.kind] ? KIND[candidate.kind] : "common.text.unavailable")));
    if (candidate.why && candidate.why !== candidate.hold_reason) meta.append(el("span", "", readText("workbench.settings-memory.because-named", { why: candidate.why })));
    if (candidate.work) meta.append(el("span", "", readText("workbench.settings-memory.work-named", { title: candidate.work.title })));
    copy.append(el("strong", "memory-text", candidate.text), meta);
    if (candidate.hold_reason) copy.append(el("span", "memory-hold", candidate.hold_reason));
    const actions = el("div", "memory-actions");
    const keep = button(readText("workbench.settings-memory.keep"), "mw-btn--primary", readText("workbench.settings-memory.keep-named", { text: candidate.text }));
    keep.addEventListener("click", () => run(page, () => decide("accept"), "workbench.settings-memory.kept"));
    const reword = button(readText("workbench.settings-memory.edit-then-keep"), "mw-btn--ghost");
    reword.addEventListener("click", () => openEditor(page, row, (editor) => {
      const accept = mutation(page, editor);
      return textEditor(page, editor, candidate.text, async (text) => { await accept(`/candidates/${encodeURIComponent(candidate.candidate_id)}/accept`, { text, expected_version: candidate.version }); }, "workbench.settings-memory.kept");
    }));
    const drop = button(readText("workbench.settings-memory.no"), "mw-btn--ghost", readText("workbench.settings-memory.no-named", { text: candidate.text }));
    drop.addEventListener("click", () => run(page, () => decide("discard"), "workbench.settings-memory.will-not-be-suggested-again"));
    actions.append(keep, reword, drop);
    row.append(copy, actions);
    return row;
  }));
  page.part("candidates-section").hidden = !list.childElementCount;
}

export function paintPairs(page: MemoryPage, pairs: MemoryPair[]) {
  const { api, part } = page;
  const list = part("pairs");
  part("pairs-section").hidden = false;
  list.replaceChildren();
  pairs.forEach((pair) => {
    const row = el("li", "memory-row memory-row--pair");
    const copy = el("div", "memory-row-copy");
    copy.append(el("span", "memory-tag memory-tag--state", readText(pair.kind === "conflict" ? "workbench.settings-memory.may-conflict" : "workbench.settings-memory.may-repeat") + (pair.why ? " · " + pair.why : "")));
    ([["a", pair.a], ["b", pair.b]] as const).forEach(([side, item]) => {
      const line = el("div", "memory-pair-line");
      const keep = button(readText("workbench.settings-memory.keep-one"), "mw-btn--secondary", readText("workbench.settings-memory.keep-2-named", { text: item.text }));
      keep.addEventListener("click", () => run(page, () => api.resolvePair(pair.pair_id, side), "workbench.settings-memory.kept-other-switched-off"));
      line.append(el("strong", "memory-text", item.text), el("span", "settings-muted", readText(SOURCE[item.source] ? SOURCE[item.source] : "common.text.unavailable")), keep);
      copy.append(line);
    });
    const both = button(readText("workbench.settings-memory.keep-both"), "mw-btn--ghost");
    both.addEventListener("click", () => run(page, () => api.resolvePair(pair.pair_id, "both"), "workbench.settings-memory.both-kept-pair-will-not-come-up-again"));
    const actions = el("div", "memory-actions");
    actions.append(both);
    row.append(copy, actions);
    list.append(row);
  });
}

function paintUpkeep({ part }: MemoryPage, data: MemoryData) {
  const last = data.last_upkeep;
  if (!last) return;
  const done = [
    last.expired ? readText("workbench.settings-memory.expired-n", { n: last.expired }) : "",
    last.unused ? readText("workbench.settings-memory.unused-n", { n: last.unused }) : "",
    last.merged ? readText("workbench.settings-memory.merged-n", { n: last.merged }) : "",
    last.basis_gone ? readText("workbench.settings-memory.basis-gone-n", { n: last.basis_gone }) : "",
    last.resumed ? readText("workbench.settings-memory.resumed-n", { n: last.resumed }) : "",
    last.pairs ? readText("workbench.settings-memory.choose-n", { n: last.pairs }) : "",
  ].filter(Boolean).join(" · ");
  part("upkeep").textContent =
    readText("workbench.settings-memory.last-tidied-at", { date: day(last.at), time: globalThis.format.date(new Date(last.at).toISOString(), "time") }) +
    " · " +
    (done || readText("workbench.settings-memory.nothing-do"));
}

export function paint(page: MemoryPage) {
  const { data, session } = page.state;
  if (!data) return;
  fillScenes(page, data);
  paintSummary(page, data);
  if (!session) {
    paintChanges(page, data);
    paintPairs(page, data.pairs || []);
    paintPrefs(page, data);
    paintUpkeep(page, data);
  }
  paintCandidates(page, data);
  paintItems(page);
  paintNavigation(page);
}
