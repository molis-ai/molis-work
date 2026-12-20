import type { MemoryManagementItem } from "@molis-ai/molis-work-contracts/services/memory";
import { memoryBase } from "./api.js";
import { dispatch, mutation, run } from "./commands.js";
import { historyPanel, itemEditor, renewalEditor, type Change } from "./editors.js";
import { day, expiryText, FORMAL_KIND, memoryLabels, readText, REASON, SOURCE, STATE } from "./labels.js";
import { paintSelection } from "./navigation.js";
import { button, el, type MemoryPage } from "./page.js";
import { newCommand } from "./pending.js";

// Whichever way a dialog closes, focus goes back to the element the person used: focus they have genuinely moved
// somewhere visible stands, but a stale hidden remnant (the menu item a closed fold hides, the old dialog's own
// focus) does not block the way back. A trigger that has since been hidden or redrawn away hands focus to a
// visible fallback — the page's add button, when the trigger is gone.
// Shown is more than a box: the focus a closing dialog hands back can still carry geometry from menu content its
// fold has already closed, so every closed details ancestor decides — only a detail's own first summary line shows.
function shown<T extends Element>(element: T | undefined) {
  if (!element?.isConnected || !element.getClientRects().length || element.closest("[hidden]")) return null;
  for (let ancestor = element.parentElement; ancestor; ancestor = ancestor.parentElement) {
    if (!(ancestor instanceof HTMLDetailsElement) || ancestor.open) continue;
    const summary = [...ancestor.children].find((child) => child.tagName === "SUMMARY");
    if (!summary?.contains(element)) return null;
  }
  return element;
}
function focusBack(page: MemoryPage, trigger: HTMLElement) {
  if (document.querySelector("dialog[open]")) return;
  const current = document.activeElement;
  // Unset focus — none, the body, the root — is not a choice the person made: the way back stays open.
  const chosen =
    current instanceof Element &&
    current !== document.body &&
    current !== document.documentElement &&
    current !== trigger &&
    shown(current);
  if (chosen) return;
  (shown(trigger) || page.part("add"))?.focus({ preventScroll: true });
}

type Project = { project_id: string; display_name: string };
// From the personal page a memory moves into a project the person picks; that project's own route decides and checks it.
function moveIntoProject(page: MemoryPage, item: MemoryManagementItem, trigger: HTMLElement) {
  const { root, fail } = page;
  const projectChoices: Project[] = (() => {
    try {
      return JSON.parse(root.dataset.memoryProjects || "[]");
    } catch {
      return [];
    }
  })();
  if (!projectChoices.length) {
    fail(new Error(readText("workbench.settings-memory.no-project-to-move-into")));
    return;
  }
  const dialog = el("dialog", "mw-dialog memory-confirm memory-project-picker");
  dialog.dataset.slot = "dialog";
  const titleId = "memory-project-" + Date.now().toString(36);
  dialog.setAttribute("aria-labelledby", titleId);
  const form = el("form", "mw-form mw-dialog__shell");
  form.method = "dialog";
  const header = el("header", "mw-form__header"),
    heading = el("div"),
    h2 = el("h2", "", readText("workbench.settings-memory.move-into-which-project"));
  h2.id = titleId;
  heading.append(h2, el("p", "", readText("workbench.settings-memory.after-moving-used-only-in-that-project")));
  header.append(heading);
  const list = el("div", "memory-project-choices");
  let chosen: Project | undefined;
  projectChoices.forEach((choice) => {
    const option = el("button", "mw-btn mw-btn--secondary mw-btn--md", choice.display_name);
    option.type = "button";
    option.addEventListener("click", () => {
      chosen = choice;
      dialog.close();
    });
    list.append(option);
  });
  const footer = el("footer", "mw-form__footer"),
    cancel = el("button", "mw-btn mw-btn--ghost mw-btn--md", readText("workbench.settings-memory.cancel"));
  cancel.type = "button";
  cancel.addEventListener("click", () => dialog.close());
  footer.append(cancel);
  form.append(header, list, footer);
  dialog.append(form);
  dialog.addEventListener("click", (event) => {
    if (event.target === dialog) dialog.close();
  });
  dialog.addEventListener("close", () => {
    dialog.remove();
    focusBack(page, trigger);
    if (!chosen) return;
    const command = newCommand(
      page.state.data,
      [
        "/change",
        {
          action: "move",
          to: "project",
          memory_id: item.memory_id,
          expected_version: item.version,
        },
      ],
      memoryBase(chosen.project_id),
    );
    void run(page, () => dispatch(page, command), "workbench.settings-memory.moved-2");
  });
  root.append(dialog);
  dialog.showModal();
  list.querySelector("button")?.focus();
}

export function paintItems(page: MemoryPage) {
  const { state, part, api, fail } = page;
  const { data, selected, scope, session, project } = state;
  if (!data) return;
  const { classificationText, appliesText } = memoryLabels(state);
  const list = part("list");
  list.replaceChildren();
  paintSelection(page);
  // A project's page also holds the memories of the Characters working in it: each labelled with its Character.
  const mine = (item: MemoryManagementItem) =>
    item.scope === scope || (scope === "project" && item.scope === "character");
  const items = (data.items || []).filter(mine);
  if (!items.length) {
    list.append(
      el(
        "li",
        "memory-empty settings-muted",
        readText(
          data.exhausted
            ? "workbench.settings-memory.no-memories-match"
            : "workbench.settings-memory.search-not-finished-continue-check-more-memories",
        ),
      ),
    );
    return;
  }
  items.forEach((item) => {
    const row = el("li", "memory-row" + (item.state !== "active" ? " is-off" : "")),
      submit = mutation(page);
    const change: Change = (values) =>
      submit("/change", { ...values, memory_id: item.memory_id, expected_version: item.version });
    row.dataset.memoryId = item.memory_id;
    const choice = el("input", "");
    choice.type = "checkbox";
    choice.dataset.memorySelect = "";
    choice.hidden = Boolean(session);
    choice.setAttribute("aria-label", readText("workbench.settings-memory.select-memory-named", { text: item.text }));
    choice.checked = selected.has(item.memory_id);
    choice.addEventListener("change", () => {
      if (choice.checked) selected.set(item.memory_id, item.version);
      else selected.delete(item.memory_id);
      paintSelection(page);
    });
    const copy = el("div", "memory-row-copy"),
      heading = el("label", "memory-toolbar");
    const position = el("span", "settings-muted");
    position.dataset.memorySelectionIndex = "";
    position.hidden = true;
    heading.append(choice, position, el("strong", "memory-text", item.text));
    copy.append(heading);
    const meta = el("div", "memory-meta");
    meta.append(
      el("span", "memory-tag", readText(FORMAL_KIND[item.kind] ? FORMAL_KIND[item.kind] : "common.text.unavailable")),
    );
    meta.append(el("span", "memory-tag", classificationText(item.classification)));
    meta.append(
      el("span", "", readText("workbench.settings-memory.valid-until-named", { value: expiryText(item.expires_at) })),
    );
    if (item.expired)
      meta.append(el("span", "memory-tag memory-tag--state", readText("workbench.settings-memory.expired-2")));
    if (item.scope === "character")
      meta.append(
        el(
          "span",
          "memory-tag memory-tag--character",
          readText("workbench.settings-memory.role-named", { title: item.character_title || readText("workbench.settings-memory.actor-agent") }),
        ),
      );
    if (item.plugin_id)
      meta.append(el("span", "memory-tag", readText("workbench.settings-memory.plugins-n", { name: readText("workbench.settings-memory.src-plugin-generic") })));
    meta.append(
      el(
        "span",
        "memory-tag memory-tag--" + item.source,
        readText("workbench.settings-memory.source-at", {
          source: readText(SOURCE[item.source] ? SOURCE[item.source] : "common.text.unavailable"),
          at: day(item.created_at),
        }),
      ),
    );
    if (item.state !== "active") {
      const status = el(
        "span",
        "memory-tag memory-tag--state",
        readText(STATE[item.state]) +
          (item.state_reason && REASON[item.state_reason] ? " · " + readText(REASON[item.state_reason]) : ""),
      );
      status.dataset.mwState = item.state;
      meta.append(status);
    }
    meta.append(
      el(
        "span",
        "",
        readText("workbench.settings-memory.applies-named", {
          value: appliesText(item.applies, item.scope, item.classification),
        }),
      ),
    );
    meta.append(
      el(
        "span",
        "",
        item.last_used
          ? readText("workbench.settings-memory.last-referenced-turn-named", { title: item.last_used.title }) +
              " · " +
              day(item.last_used.at)
          : readText("workbench.settings-memory.no-confirmed-reference"),
      ),
    );
    copy.append(meta);
    const origin = el("details", "memory-origin");
    origin.append(el("summary", "", readText("workbench.settings-memory.provenance")), el("p", "", item.origin));
    copy.append(origin);
    const actions = el("div", "memory-actions");
    // A long-term memory learned in this session is shown here but belongs to its own page: the session cannot change it.
    if (session && item.classification?.lifecycle !== "session") {
      const elsewhere = el(
        "a",
        "mw-btn mw-btn--ghost mw-btn--sm",
        readText(
          item.project_id
            ? "workbench.settings-memory.manage-in-project"
            : "workbench.settings-memory.manage-in-personal",
        ),
      );
      elsewhere.href = (item.project_id ? "/projects/" + encodeURIComponent(item.project_id) : "") + "/settings/memory";
      elsewhere.dataset.memoryManageElsewhere = "";
      actions.append(elsewhere);
      row.append(copy, actions);
      list.append(row);
      return;
    }
    const edit = button(
      readText("workbench.settings-memory.edit"),
      "mw-btn--ghost",
      readText("workbench.settings-memory.edit-named", { text: item.text }),
    );
    edit.addEventListener("click", () => {
      const editor = itemEditor(page, item, submit);
      row.replaceChildren(editor);
      editor.querySelector("textarea")!.focus();
    });
    const toggleLabel = readText(
      item.state === "disabled" ? "workbench.settings-memory.switch" : "workbench.settings-memory.switch-off",
    );
    const toggle = button(
      toggleLabel,
      "mw-btn--ghost",
      readText("workbench.settings-memory.toggle-named", { label: toggleLabel, text: item.text }),
    );
    toggle.addEventListener("click", () =>
      run(
        page,
        () => change({ action: item.state === "active" ? "disable" : "enable" }),
        item.state === "active"
          ? "workbench.settings-memory.switched-off-will-not-be-used"
          : "workbench.settings-memory.switched",
      ),
    );
    const more = el("details", "memory-more mw-menu-host");
    const summary = el("summary", "mw-btn mw-btn--ghost mw-btn--sm", "⋯");
    summary.setAttribute("aria-label", readText("workbench.settings-memory.more-named", { text: item.text }));
    const menu = el("div", "memory-menu mw-menu");
    const menuItem = (text: string, handler: () => void, danger?: boolean) => {
      const node = el("button", "mw-menu__item" + (danger ? " mw-menu__item--danger" : ""), text);
      node.type = "button";
      node.addEventListener("click", () => {
        more.open = false;
        handler();
      });
      menu.append(node);
    };
    if (item.scope !== "character" && !item.plugin_id)
      menuItem(
        readText(
          item.scope === "project"
            ? "workbench.settings-memory.make-personal"
            : "workbench.settings-memory.make-project-memory",
        ),
        () => {
          if (item.scope === "personal" && !project) {
            moveIntoProject(page, item, summary);
            return;
          }
          run(
            page,
            () => change({ action: "move", to: item.scope === "project" ? "personal" : "project" }),
            "workbench.settings-memory.moved-2",
          );
        },
      );
    if (item.expired && item.expires_at && item.classification?.lifecycle !== "session")
      menuItem(readText("workbench.settings-memory.renew-expiry"), () => {
        const editor = renewalEditor(page, item, change);
        copy.replaceChildren(editor);
        editor.querySelector("input")!.focus();
      });
    menuItem(readText("workbench.settings-memory.history"), () => historyPanel(page, item, copy));
    if (item.scope === "project" && project)
      menuItem(readText("workbench.settings-memory.promote-project-guidance"), async () => {
        try {
          window.location.assign(await api.guidanceUrl(item.memory_id, item.version));
        } catch (failure) {
          fail(failure);
        }
      });
    menuItem(
      readText("workbench.settings-memory.delete"),
      async () => {
        await run(page, () => change({ action: "remove" }), "workbench.settings-memory.deleted");
        focusBack(page, summary);
      },
      true,
    );
    more.append(summary, menu);
    actions.append(edit, toggle, more);
    row.append(copy, actions);
    list.append(row);
  });
}
