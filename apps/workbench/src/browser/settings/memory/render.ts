import type { MemoryPair } from "@molis-ai/molis-work-contracts/services/memory";
import { mutation, run } from "./commands.js";
import { textEditor } from "./editors.js";
import { paintItems } from "./items.js";
import { actorText, CHANGE, day, KIND, memoryLabels, readText, SOURCE } from "./labels.js";
import { paintNavigation, paintSelection } from "./navigation.js";
import { button, el, type MemoryPage } from "./page.js";
import { paintPrefs } from "./preferences.js";
import type { MemoryData } from "./state.js";

function fillScenes({ root }: MemoryPage, data: MemoryData) {
  for (const select of root.querySelectorAll<HTMLSelectElement>('[data-memory-filter="scene"]')) {
    const before = [...select.options].find((option) => option.value === "assistant") || null;
    for (const { scene, name } of data.scenes || []) {
      if ([...select.options].some((option) => option.value === scene)) continue;
      const option = el("option", "", name);
      option.value = scene;
      select.insertBefore(option, before);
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
        : readText("workbench.settings-memory.session-owner-plugin", {
            owner: owner.title || owner.plugin_id || "",
            scene: sceneText(owner.kind),
          });
    ownerBox.dataset.memorySessionScene = owner.kind || "";
    ownerBox.dataset.memorySessionPlugin = owner.plugin_id || "";
    ownerBox.dataset.memorySessionProvider = owner.provider_id || "";
    ownerBox.hidden = false;
  } else if (ownerBox) {
    ownerBox.hidden = true;
  }
  const parts = [
    data.total.kind === "exact"
      ? readText(
          scope === "project" ? "workbench.settings-memory.project-count" : "workbench.settings-memory.personal-count",
          { count: data.total.value },
        )
      : readText(
          scope === "project"
            ? "workbench.settings-memory.project-memory"
            : "workbench.settings-memory.personal-memories",
        ) +
        " · " +
        readText("workbench.settings-memory.total-unknown"),
  ];
  if (data.candidates?.length)
    parts.push(data.candidates.length + " " + readText("workbench.settings-memory.waiting-2"));
  part("summary").textContent = parts.join(" · ");
}

function paintChanges(page: MemoryPage, data: MemoryData) {
  const { part } = page;
  // What happened without the person's own hand here: automatic changes, and what works kept or forgot for them.
  const list = part("changes"),
    changes = (data.changes || []).filter((change) => change.by !== "person" || change.work).slice(0, 6);
  part("changes-section").hidden = !changes.length;
  list.replaceChildren();
  changes.forEach((change) => {
    const row = el("li", "memory-change" + (change.state === "undone" ? " is-undone" : ""));
    const copy = el("div", "memory-change-copy");
    const head =
      change.state === "undone"
        ? readText("workbench.settings-memory.undone-deleted-memory")
        : change.text
          ? readText("workbench.settings-memory.change-named", {
              change: readText(CHANGE[change.kind] ? CHANGE[change.kind] : "common.text.unavailable"),
              text: change.text,
            })
          : readText(CHANGE[change.kind] ? CHANGE[change.kind] : "common.text.unavailable") +
            (change.moved_to
              ? " · " +
                readText(
                  change.moved_to === "personal"
                    ? "workbench.settings-memory.moved-to-personal"
                    : "workbench.settings-memory.moved-to-project",
                )
              : change.memory_id && change.kind !== "removed"
                ? " · " + readText("workbench.settings-memory.since-deleted-its-text-not-kept")
                : "");
    copy.append(el("strong", "", head));
    const meta = [
      day(change.at),
      actorText(change.by),
      change.undone_by ? readText("workbench.settings-memory.undone-by", { actor: actorText(change.undone_by) }) : "",
      change.rule,
      change.reason,
      change.work ? readText("workbench.settings-memory.work-named", { title: change.work.title }) : "",
    ]
      .filter(Boolean)
      .join(" · ");
    if (meta) copy.append(el("span", "settings-muted", meta));
    row.append(copy);
    if (change.undoable && change.state === "active") {
      const undo = button(
          readText("workbench.settings-memory.undo"),
          "mw-btn--secondary",
          readText("workbench.settings-memory.undo-named", { text: change.text || "" }),
        ),
        revert = mutation(page);
      undo.addEventListener("click", async () => {
        await run(
          page,
          () => revert(`/changes/${encodeURIComponent(change.change_id)}/undo`, {}),
          "workbench.settings-memory.undo-done",
        );
      });
      row.append(undo);
    }
    list.append(row);
  });
  paintSelection(page);
}

function paintCandidates(page: MemoryPage, data: MemoryData) {
  const { part } = page;
  const list = part("candidates"),
    candidates = data.candidates || [];
  part("candidates-section").hidden = !candidates.length;
  list.replaceChildren();
  candidates.forEach((candidate) => {
    const row = el("li", "memory-row memory-row--candidate"),
      submit = mutation(page);
    const decide = (action: "accept" | "discard", values: { text?: string } = {}) =>
      submit(`/candidates/${encodeURIComponent(candidate.candidate_id)}/${action}`, {
        ...values,
        expected_version: candidate.version,
      });
    const copy = el("div", "memory-row-copy");
    copy.append(el("strong", "memory-text", candidate.text));
    const meta = el("div", "memory-meta");
    meta.append(
      el("span", "memory-tag", readText(KIND[candidate.kind] ? KIND[candidate.kind] : "common.text.unavailable")),
    );
    // Held by the gate, the reason it waits is its whole basis: said once, below, not twice.
    if (candidate.why && candidate.why !== candidate.hold_reason)
      meta.append(el("span", "", readText("workbench.settings-memory.because-named", { why: candidate.why })));
    if (candidate.work)
      meta.append(el("span", "", readText("workbench.settings-memory.work-named", { title: candidate.work.title })));
    copy.append(meta);
    if (candidate.hold_reason) copy.append(el("span", "memory-hold", candidate.hold_reason));
    const actions = el("div", "memory-actions");
    const keep = button(
      readText("workbench.settings-memory.keep"),
      "mw-btn--primary",
      readText("workbench.settings-memory.keep-named", { text: candidate.text }),
    );
    keep.addEventListener("click", () => run(page, () => decide("accept"), "workbench.settings-memory.kept"));
    const reword = button(readText("workbench.settings-memory.edit-then-keep"), "mw-btn--ghost");
    reword.addEventListener("click", () => {
      const editor = textEditor(
        page,
        candidate.text,
        async (text) => {
          await decide("accept", { text });
        },
        "workbench.settings-memory.kept",
      );
      row.replaceChildren(editor);
      editor.querySelector("textarea")!.focus();
    });
    const drop = button(
      readText("workbench.settings-memory.no"),
      "mw-btn--ghost",
      readText("workbench.settings-memory.no-named", { text: candidate.text }),
    );
    drop.addEventListener("click", () =>
      run(page, () => decide("discard"), "workbench.settings-memory.will-not-be-suggested-again"),
    );
    actions.append(keep, reword, drop);
    row.append(copy, actions);
    list.append(row);
  });
}

export function paintPairs(page: MemoryPage, pairs: MemoryPair[]) {
  const { api, part } = page;
  const list = part("pairs");
  part("pairs-section").hidden = false;
  list.replaceChildren();
  pairs.forEach((pair) => {
    const row = el("li", "memory-row memory-row--pair");
    const copy = el("div", "memory-row-copy");
    copy.append(
      el(
        "span",
        "memory-tag memory-tag--state",
        readText(
          pair.kind === "conflict" ? "workbench.settings-memory.may-conflict" : "workbench.settings-memory.may-repeat",
        ) + (pair.why ? " · " + pair.why : ""),
      ),
    );
    (
      [
        ["a", pair.a],
        ["b", pair.b],
      ] as const
    ).forEach(([side, item]) => {
      const line = el("div", "memory-pair-line");
      line.append(
        el("strong", "memory-text", item.text),
        el("span", "settings-muted", readText(SOURCE[item.source] ? SOURCE[item.source] : "common.text.unavailable")),
      );
      const keep = button(
        readText("workbench.settings-memory.keep-one"),
        "mw-btn--secondary",
        readText("workbench.settings-memory.keep-2-named", { text: item.text }),
      );
      keep.addEventListener("click", () =>
        run(page, () => api.resolvePair(pair.pair_id, side), "workbench.settings-memory.kept-other-switched-off"),
      );
      line.append(keep);
      copy.append(line);
    });
    const both = button(readText("workbench.settings-memory.keep-both"), "mw-btn--ghost");
    both.addEventListener("click", () =>
      run(
        page,
        () => api.resolvePair(pair.pair_id, "both"),
        "workbench.settings-memory.both-kept-pair-will-not-come-up-again",
      ),
    );
    const actions = el("div", "memory-actions");
    actions.append(both);
    row.append(copy, actions);
    list.append(row);
  });
}

function paintUpkeep({ part }: MemoryPage, data: MemoryData) {
  const box = part("upkeep"),
    last = data.last_upkeep;
  if (!last) return;
  const done = [
    last.expired ? readText("workbench.settings-memory.expired-n", { n: last.expired }) : "",
    last.unused ? readText("workbench.settings-memory.unused-n", { n: last.unused }) : "",
    last.merged ? readText("workbench.settings-memory.merged-n", { n: last.merged }) : "",
    last.basis_gone ? readText("workbench.settings-memory.basis-gone-n", { n: last.basis_gone }) : "",
    last.pairs ? readText("workbench.settings-memory.choose-n", { n: last.pairs }) : "",
  ]
    .filter(Boolean)
    .join(" · ");
  box.textContent =
    readText("workbench.settings-memory.last-tidied-at", {
      date: day(last.at),
      time: globalThis.format.date(new Date(last.at).toISOString(), "time"),
    }) +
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
  page.part("new").hidden = true;
}
