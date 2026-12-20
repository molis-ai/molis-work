import type { PushPreview, PushPublishResult, PushTargetView, PushWithdrawResult } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { escapeHtml, icon, listArg, renderButton, renderSkeleton } from "@molis-ai/molis-work-plugin-sdk/ui";
import { anchorRect } from "../shell/anchor.js";
import { latestRead, type PublishingHost, type PublishingRequest } from "./ports.js";
import type { ToPublishItem } from "./to-publish.js";
import { day, versionHeading, versionName } from "./words.js";

/** Every version of one object that went somewhere: which projects, who uses it, taking it back. Under the words it is opened from. */
export function openSent(anchor: HTMLElement, item: ToPublishItem, host: { readonly ask: PublishingRequest; changed(): Promise<void> } & Pick<PublishingHost, "showToast">): void {
  const t = globalThis.t,
    subject = { kind: item.kind, id: item.id };
  const menu = document.createElement("div");
  menu.className = "mw-menu publish-sent";
  menu.setAttribute("popover", "auto");
  menu.setAttribute("role", "dialog");
  menu.ariaLabel = t.text("workbench.publishing.where-it-went", { title: item.title });
  menu.innerHTML = renderSkeleton({ className: "publish-sk" }).repeat(3);
  document.body.append(menu);
  const at = anchorRect(anchor);
  menu.style.top = Math.min(at.bottom + 6, innerHeight - 120) + "px";
  menu.style.maxHeight = innerHeight - parseFloat(menu.style.top) - 12 + "px";
  menu.showPopover();
  menu.style.left = Math.max(10, Math.min(at.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
  const reads = latestRead();
  menu.addEventListener("toggle", (event) => {
    if (event.newState !== "closed") return;
    reads.abort();
    menu.remove();
    if (!anchor.inert && !anchor.closest("[inert]")) anchor.focus({ preventScroll: true });
  });

  let targets: readonly PushTargetView[] = [],
    projects: PushPreview["projects"] = [],
    asking = "";
  const act = (label: string, name: string, version: string, more: Partial<Parameters<typeof renderButton>[0]> = {}) =>
    renderButton({ variant: "ghost", size: "sm", label, ...more, attrs: { "data-sent": name, "data-version": version } });
  const titleOf = (id: string) => projects.find(({ project_id }) => project_id === id)?.title ?? t.text("workbench.publishing.project-gone");
  const noteOf = (target: PushTargetView) => {
    if (target.in_use) return t.text("workbench.publishing.in-use");
    const reference = projects.find(({ project_id }) => project_id === target.partition_id)?.references?.[0];
    if (target.in_use === null || !reference || reference.state === "withdrawn") return "";
    return t.text("workbench.publishing.project-uses", { version: versionName(reference) });
  };
  const draw = () => {
    const versions = [...new Set(targets.map(({ publication }) => publication.version.asset_uuid))].map((uuid) => targets.filter(({ publication }) => publication.version.asset_uuid === uuid));
    menu.innerHTML = versions
      .map((went) => {
        const { publication, state } = went[0]!,
          uuid = publication.version.asset_uuid,
          gone = state === "withdrawn";
        const head = `<header${gone ? " data-gone" : ""}><strong>${escapeHtml(versionHeading(publication))}</strong><small>${escapeHtml(gone ? t.text("workbench.publishing.withdrawn") : day(publication.published_at))}</small>${
          gone || asking === uuid ? "" : act(t.text("workbench.publishing.withdraw"), "ask", uuid)
        }</header>`;
        if (asking === uuid)
          return `<section>${head}<div class="publish-ask" role="alertdialog" aria-labelledby="publish-ask"><p id="publish-ask">${escapeHtml(
            t.text("workbench.publishing.withdraw-means", { projects: listArg(went.map(({ partition_id }) => titleOf(partition_id))) }),
          )}</p><p>${escapeHtml(t.text("workbench.publishing.withdraw-is-final"))}</p>${renderButton({ variant: "secondary", size: "sm", label: t.text("workbench.publishing.keep-it"), attrs: { "data-sent": "keep" } })}${act(
            t.text("workbench.publishing.withdraw-version", { version: versionName(publication) }),
            "withdraw",
            uuid,
            { variant: "danger-outline" },
          )}</div></section>`;
        return `<section>${head}${went
          .filter(({ settled }) => !gone || !settled)
          .map(
            (target) =>
              `<div class="publish-row">${target.settled ? "" : icon("circle-alert")}<span class="publish-words"><span>${escapeHtml(titleOf(target.partition_id))}</span><small>${escapeHtml(
                target.settled ? noteOf(target) : t.text(gone ? "workbench.publishing.may-still-read" : "workbench.publishing.not-there-yet"),
              )}</small></span>${target.settled ? "" : gone ? act(t.text("workbench.publishing.withdraw-again"), "withdraw", uuid) : act(t.text("workbench.publishing.finish"), "resume", uuid)}</div>`,
          )
          .join("")}</section>`;
      })
      .join("");
  };
  const read = async () => {
    const { signal, isCurrent } = reads.begin();
    try {
      const options = { signal, look: true };
      const [went, look] = await Promise.all([host.ask<{ targets: PushTargetView[] }>("targets", { subject }, options), host.ask<PushPreview>("preview", { subjects: [subject] }, options)]);
      if (!isCurrent()) return;
      targets = went.targets;
      projects = look.projects;
      draw();
    } catch (error) {
      if (!isCurrent()) return;
      menu.innerHTML = '<p class="publish-note" role="alert"></p>';
      molisWorkRequest.show(menu.querySelector("p")!, error, t.text("workbench.publishing.could-not-read"));
    }
  };
  menu.addEventListener("click", (event) => {
    const button = (event.target as Element).closest<HTMLButtonElement>("[data-sent]"),
      uuid = button?.dataset.version ?? "";
    if (!button) return;
    if (button.dataset.sent === "ask" || button.dataset.sent === "keep") {
      const before = asking;
      asking = uuid;
      draw();
      return menu.querySelector<HTMLElement>(uuid ? '[data-sent="keep"]' : `[data-sent="ask"][data-version="${CSS.escape(before)}"]`)?.focus();
    }
    button.disabled = true;
    const withdrawing = button.dataset.sent === "withdraw";
    void host
      .ask<Partial<PushWithdrawResult> & Partial<Pick<PushPublishResult, "targets">>>(withdrawing ? "withdraw" : "resume", { version_uuid: uuid })
      .then(
        ({ unfinished, targets }) => {
          asking = "";
          const n = targets?.filter(({ error_code }) => error_code).length;
          if (n) host.showToast(t.text("workbench.publishing.missing-n", { n }), true);
          if (withdrawing) host.showToast(t.text(unfinished?.length ? "workbench.publishing.withdrawn-not-everywhere" : "workbench.publishing.withdrawn-done"));
        },
        (error) => host.showToast(error, true),
      )
      .then(() => Promise.all([host.changed(), menu.isConnected ? read() : undefined]));
  });
  void read();
}
