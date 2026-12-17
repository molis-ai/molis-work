import type {
  MemoryApplies,
  MemoryChangeRequest,
  MemoryFormalKind,
  MemoryKind,
  MemoryManagementItem,
  MemoryWriteRequest,
} from "@molis-ai/molis-work-contracts/services/memory";
import { mutation, run } from "./commands.js";
import { actorText, day, expiryText, FORMAL_KIND, KIND, memoryLabels, readText } from "./labels.js";
import { button, el, type MemoryPage } from "./page.js";

export function textEditor(page: MemoryPage, text: string, save: (value: string) => Promise<void>, done: string) {
  const { paint } = page;
  const form = el("form", "memory-editor");
  const area = el("textarea", "mw-input memory-editor-text");
  area.value = text;
  area.rows = 2;
  area.setAttribute("aria-label", readText("workbench.settings-memory.memory-2"));
  const row = el("div", "memory-editor-actions");
  const ok = button(readText("workbench.settings-memory.save"), "mw-btn--primary");
  ok.type = "submit";
  const cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  cancel.addEventListener("click", () => paint());
  row.append(cancel, ok);
  form.append(area, row);
  form.addEventListener("submit", (event) => {
    event.preventDefault();
    const value = area.value.trim();
    if (value) run(page, () => save(value), done);
  });
  return form;
}

type ClassificationInput = Pick<MemoryManagementItem, "classification" | "expires_at"> & { expired?: boolean };
function classificationFields(page: MemoryPage, item: ClassificationInput) {
  const sessionMode = Boolean(page.state.session);
  const { pluginScenes, classificationText, sceneText } = memoryLabels(page.state);
  const host = el("details", "memory-origin"),
    scenes = el("div", "memory-editor-fields");
  host.append(
    el("summary", "", readText("workbench.settings-memory.classification-expiry")),
    el(
      "p",
      "settings-muted",
      readText("workbench.settings-memory.original-classification") +
        readText("common.punctuation.label-separator") +
        classificationText(item.classification),
    ),
  );
  // The Host's plugin scenes, and any scene this memory is already in, so a correction never drops a box the person did not untick.
  const sceneNames = [
    ...new Set([
      ...pluginScenes().map((row) => row.scene),
      ...(item.classification?.scenes || []).filter((scene) => scene !== "assistant" && scene !== "common"),
      "assistant",
      "common",
    ]),
  ];
  const initialScenes = sceneNames.filter((scene) => item.classification?.scenes.includes(scene));
  scenes.setAttribute("role", "group");
  scenes.setAttribute("aria-label", readText("workbench.settings-memory.applies-2"));
  host.append(el("strong", "settings-muted", readText("workbench.settings-memory.applies-2")), scenes);
  for (const scene of sceneNames) {
    const label = el("label", "settings-check"),
      box = el("input");
    box.type = "checkbox";
    box.value = scene;
    box.dataset.memoryScene = "";
    box.checked = Boolean(item.classification?.scenes.includes(scene));
    label.append(box, document.createTextNode(" " + sceneText(scene)));
    scenes.append(label);
  }
  const fields = el("div", "memory-editor-fields"),
    lifecycle = el("select", "mw-select");
  lifecycle.setAttribute("aria-label", readText("workbench.settings-memory.retention"));
  lifecycle.dataset.memoryLifecycle = "";
  for (const [key, title] of [
    ["", readText("workbench.settings-memory.choose-retention-type")],
    ["long-term", readText("workbench.settings-memory.long-term")],
    ["short-term", readText("workbench.settings-memory.short-term")],
  ]) {
    const option = el("option", "", title);
    option.value = key;
    lifecycle.append(option);
  }
  if (sessionMode || item.classification?.lifecycle === "session") {
    const option = el("option", "", readText("workbench.settings-memory.within-session"));
    option.value = "session";
    option.disabled = !sessionMode;
    lifecycle.append(option);
  }
  lifecycle.value = item.classification?.lifecycle || "";
  const initialLifecycle = lifecycle.value;
  const expiry = el("select", "mw-select");
  expiry.setAttribute("aria-label", readText("workbench.settings-memory.expiry-decision"));
  expiry.dataset.memoryExpiry = "";
  for (const [key, title] of [
    ["keep", readText("workbench.settings-memory.keep-original-expiry")],
    ["set", readText("workbench.settings-memory.set-expiry-time")],
    ["remove", readText("workbench.settings-memory.remove-fixed-expiry")],
  ]) {
    const option = el("option", "", title);
    option.value = key;
    expiry.append(option);
  }
  const date = el("input", "mw-input");
  date.type = "datetime-local";
  date.dataset.mwDate = "";
  date.step = "1";
  date.dataset.mwDateClear = "false";
  date.disabled = true;
  date.hidden = true;
  date.setAttribute("aria-label", readText("workbench.settings-memory.expiry-time-local-time"));
  date.dataset.memoryExpiresAt = "";
  expiry.addEventListener("change", () => {
    date.disabled = date.hidden = expiry.value !== "set";
    date.required = expiry.value === "set";
  });
  fields.append(lifecycle, expiry, date);
  window.molisEnhanceDateInputs?.(fields);
  host.append(
    fields,
    el(
      "p",
      "settings-muted",
      readText("workbench.settings-memory.original-expiry") +
        readText("common.punctuation.label-separator") +
        (item.expires_at === undefined
          ? readText("workbench.settings-memory.not-yet-decided")
          : expiryText(item.expires_at)),
    ),
    el("p", "settings-muted", readText("workbench.settings-memory.long-term-does-not-remove-existing-expiry-short")),
  );
  return {
    host,
    read: (kindChanged: boolean) => {
      const selected = Array.from(scenes.querySelectorAll<HTMLInputElement>("input:checked"), (box) => box.value);
      if (
        !kindChanged &&
        selected.length === initialScenes.length &&
        selected.every((scene) => initialScenes.includes(scene)) &&
        lifecycle.value === initialLifecycle &&
        expiry.value === "keep"
      )
        return null;
      host.open = true;
      if (item.expired || (!sessionMode && item.classification?.lifecycle === "session"))
        throw new Error(
          readText(
            item.expired
              ? "workbench.settings-memory.memory-expired-classification-cannot-corrected-here-yet"
              : "workbench.settings-memory.session-memories-need-trusted-session-binding-classification-changes",
          ),
        );
      if (!lifecycle.value) throw new Error(readText("workbench.settings-memory.choose-retention-type"));
      if (!selected.length) throw new Error(readText("workbench.settings-memory.choose-least-one-applicable-scene"));
      if (!expiry.value) throw new Error(readText("workbench.settings-memory.choose-formal-retention"));
      const expires =
        expiry.value === "keep"
          ? item.expires_at
          : expiry.value === "remove"
            ? null
            : new Date(date.value).toISOString();
      if (lifecycle.value === "short-term" && (!expires || Date.parse(expires) <= Date.now()))
        throw new Error(readText("workbench.settings-memory.short-term-memories-need-future-expiry-time"));
      if (expiry.value === "set" && expires && Date.parse(expires) <= Date.now())
        throw new Error(readText("workbench.settings-memory.expiry-must-future"));
      const classification = {
        scenes: selected,
        lifecycle: lifecycle.value as NonNullable<MemoryWriteRequest["classification"]>["lifecycle"],
      };
      return { classification, ...(expiry.value !== "keep" ? { expires_at: expires } : {}) };
    },
  };
}

export type Change = (
  values: Omit<MemoryChangeRequest, "memory_id" | "expected_version">,
) => Promise<string[] | undefined>;
export function renewalEditor(page: MemoryPage, item: MemoryManagementItem, onSave: Change) {
  const { paint, state, fail } = page;
  const form = el("form", "memory-editor");
  const date = el("input", "mw-input");
  date.type = "datetime-local";
  date.dataset.mwDate = "";
  date.step = "1";
  date.required = true;
  date.setAttribute("aria-label", readText("workbench.settings-memory.new-expiry-time-local-time"));
  date.dataset.memoryRenewExpiry = "";
  const row = el("div", "memory-editor-actions"),
    ok = button(readText("workbench.settings-memory.confirm-renewal"), "mw-btn--primary"),
    cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  ok.type = "submit";
  cancel.addEventListener("click", () => paint());
  row.append(cancel, ok);
  form.append(
    el(
      "p",
      "settings-muted",
      readText("workbench.settings-memory.original-expiry") +
        readText("common.punctuation.label-separator") +
        expiryText(item.expires_at),
    ),
    el(
      "p",
      "settings-muted",
      readText("workbench.settings-memory.renewal-only-changes-expiry-time-disabled-paused-memories"),
    ),
    date,
    row,
  );
  window.molisEnhanceDateInputs?.(form);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (state.busy || ok.disabled) return;
    ok.disabled = true;
    try {
      const millis = date.value && date.validity.valid ? new Date(date.value).getTime() : NaN;
      if (!Number.isFinite(millis)) throw new Error(readText("workbench.settings-memory.choose-valid-expiry-time"));
      if (millis <= Date.now()) throw new Error(readText("workbench.settings-memory.expiry-must-future"));
      const expires_at = new Date(millis).toISOString();
      await run(page, () => onSave({ action: "renew", expires_at }), "workbench.settings-memory.expiry-updated");
    } catch (failure) {
      fail(failure);
    } finally {
      ok.disabled = false;
    }
  });
  return form;
}

export function itemEditor(page: MemoryPage, item: MemoryManagementItem | null, submit = mutation(page)) {
  const { paint, state, fail } = page;
  const form = el("form", "memory-editor");
  const area = el("textarea", "mw-input memory-editor-text");
  area.value = item ? item.text : "";
  area.rows = 2;
  area.required = true;
  area.placeholder = readText("workbench.settings-memory.one-sentence-that-reads-its-own-e-g");
  area.setAttribute("aria-label", readText("workbench.settings-memory.memory-2"));
  const fields = el("div", "memory-editor-fields");
  const kind = el("select", "mw-select");
  kind.setAttribute("aria-label", readText("workbench.settings-memory.kind"));
  for (const key of Object.keys(item ? FORMAL_KIND : KIND) as MemoryFormalKind[]) {
    const option = el("option", "", readText(FORMAL_KIND[key]));
    option.value = key;
    kind.append(option);
  }
  kind.value = item ? item.kind : state.scope === "project" ? "convention" : "preference";
  const task = el("input", "mw-input");
  task.placeholder = readText("workbench.settings-memory.applies-when-optional-e-g-writing-weekly-reports");
  task.setAttribute("aria-label", readText("workbench.settings-memory.applies-when"));
  task.value = item && item.applies && item.applies.task ? item.applies.task : "";
  fields.append(kind, task);
  const row = el("div", "memory-editor-actions");
  const ok = button(readText("workbench.settings-memory.save"), "mw-btn--primary");
  ok.type = "submit";
  const cancel = button(readText("workbench.settings-memory.cancel"), "mw-btn--ghost");
  cancel.addEventListener("click", () => paint());
  row.append(cancel, ok);
  const correction = item
    ? classificationFields(page, item)
    : state.session
      ? classificationFields(page, {
          classification: { scenes: [state.session.kind], lifecycle: "session" },
          expires_at: null,
        })
      : null;
  form.append(area, fields);
  if (correction) form.append(correction.host);
  form.append(row);
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const text = area.value.trim();
    if (!text) return;
    const applies: MemoryApplies = { ...item?.applies };
    if (task.value.trim()) applies.task = task.value.trim();
    else delete applies.task;
    try {
      const correctionValue = correction?.read(!item || kind.value !== item.kind);
      const message = item || correctionValue ? "workbench.settings-memory.saved" : "workbench.settings-memory.kept";
      await run(
        page,
        () =>
          item
            ? submit("/change", {
                action: correctionValue ? "reclassify" : "update",
                ...correctionValue,
                text,
                kind: kind.value as MemoryFormalKind,
                applies,
                memory_id: item.memory_id,
                expected_version: item.version,
              })
            : submit("/items", {
                scope: state.scope,
                text,
                kind: kind.value as MemoryKind,
                applies,
                ...correctionValue,
              }),
        message,
      );
    } catch (failure) {
      fail(failure);
    }
  });
  return form;
}

export function historyPanel(page: MemoryPage, item: MemoryManagementItem, host: HTMLElement) {
  const { state, api } = page;
  const active = state.reader;
  const panel = el("div", "memory-history");
  panel.append(el("span", "settings-muted", readText("workbench.settings-memory.loading")));
  host.append(panel);
  api
    .history(item.memory_id)
    .then((body) => {
      if (state.reader !== active || !panel.isConnected || state.removing) return;
      panel.replaceChildren();
      const { classificationText, appliesText } = memoryLabels(state);
      if (state.session)
        panel.append(
          el(
            "p",
            "settings-muted",
            readText("workbench.settings-memory.session-restore-keeps-current-classification-session-binding-expiry"),
          ),
        );
      const list = el("ol", "memory-history-list");
      body.revisions
        .slice()
        .reverse()
        .forEach((revision) => {
          const entry = el("li", "");
          entry.dataset.memoryHistoryVersion = String(revision.version);
          entry.append(
            el(
              "span",
              "memory-history-version",
              readText("workbench.settings-memory.version-number", { version: revision.version }) +
                " · " +
                day(revision.at) +
                " · " +
                actorText(revision.by),
            ),
            el("span", "", revision.text),
            el(
              "span",
              "settings-muted",
              readText(FORMAL_KIND[revision.kind]) +
                " · " +
                appliesText(revision.applies, item.scope, revision.classification),
            ),
            el(
              "span",
              "settings-muted",
              revision.classification
                ? classificationText(revision.classification) +
                    " · " +
                    readText("workbench.settings-memory.valid-until") +
                    readText("common.punctuation.label-separator") +
                    expiryText(revision.expires_at)
                : readText("workbench.settings-memory.historical-classification-expiry-unknown"),
            ),
            el(
              "span",
              "settings-muted",
              readText(
                revision.snapshot_available
                  ? "workbench.settings-memory.complete-historical-snapshot"
                  : "workbench.settings-memory.incomplete-history-only-text-can-adopted",
              ),
            ),
          );
          if (revision.version !== item.version) {
            const complete = revision.snapshot_available,
              label = readText(
                complete ? "workbench.settings-memory.go-back-version" : "workbench.settings-memory.use-old-text",
              );
            const back = button(label, "mw-btn--link"),
              restore = mutation(page);
            back.addEventListener("click", async () => {
              if (state.busy || back.disabled) return;
              back.disabled = true;
              try {
                await run(
                  page,
                  () =>
                    restore("/change", {
                      memory_id: item.memory_id,
                      expected_version: item.version,
                      ...(complete
                        ? { action: "restore", version: revision.version }
                        : { action: "update", text: revision.text }),
                    }),
                  complete
                    ? "workbench.settings-memory.went-back-that-version"
                    : "workbench.settings-memory.old-text-adopted",
                );
              } finally {
                back.disabled = false;
              }
            });
            entry.append(back);
          } else entry.append(el("span", "memory-tag", readText("workbench.settings-memory.current")));
          list.append(entry);
        });
      panel.append(list);
    })
    .catch((failure) => {
      if (state.reader !== active || !panel.isConnected) return;
      const note = el("span", "settings-form-error");
      molisWorkRequest.show(note, failure);
      panel.replaceChildren(note);
    });
}
