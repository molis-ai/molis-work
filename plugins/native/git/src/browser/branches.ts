import { escapeHtml, icon } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { GitPage } from "./page.js";
import { prepare } from "./source.js";

const uiText = globalThis.t;

/**
 * Branches Coding keeps for its independent writer directories are checked out there: they can be neither switched to here nor a sensible
 * PR target, so they are not offered.
 */
export const branchesOf = (page: GitPage): string[] => (page.summary?.branches ?? []).filter(branch => !branch.startsWith("molis-work/writer/"));

/** One box: typing finds a branch, and a name no branch has makes one. */
export function paintBranches(page: GitPage): void {
  const box = page.q("[data-git-branches]"), summary = page.summary;
  if (box.hidden || !summary) return;
  const typed = page.q<HTMLInputElement>("[data-git-branch-name]").value.trim(), all = branchesOf(page), held = page.busy || page.waiting ? ` disabled title="${uiText("git.review.first")}"` : "";
  const found = all.filter(branch => branch.toLowerCase().includes(typed.toLowerCase())).sort((a, b) => Number(b === summary.branch) - Number(a === summary.branch));
  const rows = found.map(branch => {
    const name = escapeHtml(branch), here = branch === summary.branch;
    return `<div class="git-b${here ? " is-cur" : ""}"><button type="button" data-git-branch-switch="${name}"${here ? " disabled" : held}><i>${here ? icon("check") : ""}</i><span translate="no">${name}</span></button>${
      here ? `<small>${uiText("git.branch.here")}</small>` : summary.branch ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-git-merge="${name}"${held}>${uiText("git.branch.merge")}</button>` : ""}</div>`;
  });
  if (typed && !all.includes(typed)) rows.push(`<div class="git-b is-new"><button type="button" data-git-branch-create${held}><i>${icon("plus")}</i><span>${uiText("git.branch.create", { name: typed })}</span></button>${
    summary.branch ? `<button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-git-branch-only${held}>${uiText("git.branch.create-only")}</button>` : ""}</div>`);
  page.q("[data-git-branch-list]").innerHTML = rows.join("");
}

function toggle(page: GitPage, open: boolean, focus = true): void {
  const box = page.q("[data-git-branches]"), button = page.q("[data-git-branch-toggle]"), field = page.q<HTMLInputElement>("[data-git-branch-name]");
  if (box.hidden === !open) return;
  box.hidden = !open;
  button.setAttribute("aria-expanded", String(open));
  field.value = "";
  if (open) {
    // Under the branch it is about, wherever the list stands.
    const frame = page.host.root.getBoundingClientRect(), at = button.getBoundingClientRect();
    box.style.left = Math.max(8, Math.min(at.left - frame.left, frame.width - 368)) + "px";
    box.style.top = at.bottom - frame.top + 4 + "px";
    paintBranches(page); field.focus({ preventScroll: true });
  } else if (focus) button.focus({ preventScroll: true });
}

export function installBranches(page: GitPage): void {
  const { lifetime } = page, box = page.q("[data-git-branches]"), button = page.q("[data-git-branch-toggle]"), field = page.q<HTMLInputElement>("[data-git-branch-name]");
  lifetime.listen(button, "click", () => toggle(page, box.hidden));
  lifetime.listen(field, "input", () => paintBranches(page));
  lifetime.listen(box, "click", event => {
    const at = (selector: string) => (event.target as Element).closest<HTMLButtonElement>(selector), name = field.value.trim();
    const go = at("[data-git-branch-switch]"), merge = at("[data-git-merge]"), make = at("[data-git-branch-create]"), only = at("[data-git-branch-only]");
    if (!go && !merge && !make && !only) return;
    toggle(page, false, false);
    if (go) { const to = go.dataset.gitBranchSwitch!; void prepare(page, { action: "branch-switch", name: to }, uiText.text("git.op.switch-to", { name: to }), button); }
    else if (merge) { const branch = merge.dataset.gitMerge!; void prepare(page, { action: "merge", branch }, uiText.text("git.op.merge-branch", { branch }), button); }
    else void prepare(page, { action: "branch-create", name, checkout: !only }, uiText.text("git.op.create-branch", { name }), button);
  });
  lifetime.listen(box, "keydown", event => {
    const key = event as KeyboardEvent, choices = [...box.querySelectorAll<HTMLButtonElement>(".git-b > button:first-child:not(:disabled)")];
    if (key.isComposing) return;
    if (key.key === "Escape") { key.preventDefault(); key.stopPropagation(); toggle(page, false); }
    else if (key.key === "Enter" && key.target === field) { key.preventDefault(); choices[0]?.click(); }
    else if (key.key === "ArrowDown" || key.key === "ArrowUp") {
      key.preventDefault();
      const at = choices.indexOf(document.activeElement as HTMLButtonElement), to = at + (key.key === "ArrowDown" ? 1 : -1);
      (to < 0 ? field : choices[Math.min(to, choices.length - 1)])?.focus();
    }
  });
  lifetime.listen(page.host.root, "pointerdown", event => { const target = event.target as Element; if (!box.hidden && !box.contains(target) && !button.contains(target)) toggle(page, false, false); });
}
