import type { FileContent } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PushReference, PushReferenceVersion } from "@molis-ai/molis-work-contracts/platform/push-publication";
import { PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import { UI_HOST_CLIENT_CODES } from "@molis-ai/molis-work-contracts/platform/ui";
import { escapeHtml, icon, renderButton, renderMenuItem, renderSkeleton, renderSwitch } from "@molis-ai/molis-work-plugin-sdk/ui";
import { markChanges } from "./changes.js";
import type { PublishingHost, PublishingRequest } from "./ports.js";
import { day, versionHeading, versionName } from "./words.js";

export interface ReferencePagesHost extends Pick<PublishingHost, "showToast"> {
  readonly ask: PublishingRequest;
  readonly projectId: string;
  readonly renderFilePreview: typeof import("@molis-ai/molis-work-design-system").renderFilePreviewHtml;
  open(reference: PushReference): void;
  openCopy(open: PlacementOpen, title: string): void;
  /** What the project uses changed: the directory reads it again. */
  changed(): void;
}
interface Opened {
  readonly file: FileContent;
  readonly related?: readonly (PushReference | null)[];
}

/**
 * A version of the person's own material as a project reads it: read-only, on one page, where a newer one is looked at before the project
 * takes it, and where a copy of the project's own is made. One page for each reference open in a tab.
 */
export function mountReferencePages(host: ReferencePagesHost) {
  const pages = new Map<string, ReturnType<typeof page>>();
  const page = (root: HTMLElement, id: string) => {
    const t = globalThis.t,
      here = { project_id: host.projectId, reference_id: id },
      opened = new Map<string, Opened>(),
      life = new AbortController();
    let reference: PushReference | null = null,
      versions: readonly PushReferenceVersion[] = [],
      looking = "",
      marking = true,
      problem: unknown = null;
    /** What stands in each part of the page. */
    const parts = new Map<string, string>();
    /** Copies asked for and not known to be made, by version: asking again is the same request, so it never makes two. */
    const copies = new Map<string, { readonly request_id: string; lost?: boolean }>();

    const used = () => reference!.version.asset_uuid;
    const shown = () => versions.find(({ version }) => version.asset_uuid === (looking || used()));
    const newest = () => versions.find(({ withdrawn_at }) => !withdrawn_at);
    const act = (label: string, name: string, more: Partial<Parameters<typeof renderButton>[0]> = {}) =>
      renderButton({ variant: "secondary", size: "sm", label, ...more, attrs: { "data-reference": name, ...more.attrs } });
    const strip = (words: string, controls: string, more = "") => `<div class="publish-strip"><p>${words}${more}</p>${controls}</div>`;

    const failed = () => `<div class="publish-strip"><p role="alert" data-reference-problem></p>${act(t.text("common.control.retry"), "again")}</div>`;
    const controls = (version: PushReferenceVersion) => {
      const mine = { version: reference!.version };
      if (copies.get(version.version.asset_uuid)?.lost) return strip(escapeHtml(t.text("workbench.publishing.copy-unknown")), act(t.text("workbench.publishing.try-again"), "copy"));
      if (looking)
        return strip(
          escapeHtml(t.text("workbench.publishing.looking-at", { version: versionName(version), used: versionName(mine) })),
          `${version.withdrawn_at || !opened.has(used()) ? "" : renderSwitch({ checked: marking, label: t.text("workbench.publishing.mark-changes"), attrs: { "data-reference-mark": "" } })}${act(t.text("workbench.publishing.not-now"), "look", { variant: "ghost" })}${
            version.withdrawn_at ? "" : act(t.text("workbench.publishing.switch-to", { version: versionName(version) }), "switch", { variant: "primary" })
          }`,
        );
      const next = newest();
      if (reference!.state === "newer_available" && next)
        return strip(
          escapeHtml(t.text("workbench.publishing.newer", { version: versionHeading(next) })),
          act(t.text("workbench.publishing.look"), "look", { attrs: { "data-version": next.version.asset_uuid } }),
          ` <small>${escapeHtml(day(next.published_at))}</small>`,
        );
      return "";
    };
    const body = (version: PushReferenceVersion) => {
      const now = opened.get(version.version.asset_uuid);
      if (version.withdrawn_at) {
        const next = newest();
        return `<div class="publish-gone"><h2>${escapeHtml(t.text("workbench.publishing.version-withdrawn"))}</h2><p>${escapeHtml(t.text("workbench.publishing.withdrawn-here"))}</p>${
          next ? act(t.text("workbench.publishing.look-at", { version: versionName(next) }), "look", { variant: "primary", attrs: { "data-version": next.version.asset_uuid } }) : ""
        }</div>`;
      }
      if (problem) return failed();
      if (!now) return `<div aria-busy="true">${renderSkeleton({ className: "publish-sk" }).repeat(4)}</div>`;
      const related = now.related?.length
        ? `<section class="publish-related"><h2>${escapeHtml(t.text("workbench.publishing.related"))}</h2>${now.related
            .map((one, at) =>
              one
                ? `<button type="button" class="publish-row" data-reference="related" data-at="${at}">${icon("file")}<span>${escapeHtml(one.version.snapshot.title)}</span></button>`
                : `<p class="publish-note">${escapeHtml(t.text("workbench.publishing.related-not-here"))}</p>`,
            )
            .join("")}</section>`
        : "";
      return `<div class="file-preview publish-text" data-reference-text>${preview(now.file)}</div>${related}`;
    };
    const preview = (file: FileContent) => host.renderFilePreview({ ...file, truncated: false }, { escape: escapeHtml, text: t.text });

    /** Written when it says something else and only then, so a press under way is not lost because another part has arrived. */
    const write = (part: "head" | "strip" | "text", html: string, more = "") => {
      if (parts.get(part) === html + more) return null;
      parts.set(part, html + more);
      const place = root.querySelector<HTMLElement>(`[data-part="${part}"]`)!,
        held = place.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.reference : undefined;
      place.innerHTML = html;
      if (held) (place.querySelector<HTMLElement>(`[data-reference="${held}"]`) ?? root.querySelector<HTMLElement>("[data-reference]"))?.focus({ preventScroll: true });
      return place;
    };
    const draw = () => {
      if (!root.isConnected && !root.parentElement) return;
      if (!parts.size)
        root.innerHTML =
          '<div class="publish-page"><header data-part="head"></header><div class="publish-page__body"><article><h1></h1><div data-part="strip"></div><div data-part="text"></div></article></div></div>';
      const version = reference && shown();
      let text: HTMLElement | null | undefined;
      if (!version) text = write("text", problem ? failed() : renderSkeleton({ className: "publish-sk" }).repeat(4));
      else {
        const gone = Boolean(version.withdrawn_at),
          title = version.version.snapshot.title,
          before = looking && marking ? opened.get(used()) : undefined;
        write(
          "head",
          `<span>${escapeHtml(t.text(gone ? "workbench.publishing.from-personal" : "workbench.publishing.read-only-from-personal"))}</span><button type="button" class="mw-btn mw-btn--ghost mw-btn--sm" data-reference="versions" aria-haspopup="menu" aria-expanded="false">${escapeHtml(versionHeading(version))}${icon("chevron-down")}</button>${
            gone || !opened.has(version.version.asset_uuid) ? "" : act(t.text("workbench.publishing.save-copy"), "copy", { variant: "ghost", icon: "edit", className: "publish-copy" })
          }`,
        );
        root.querySelector("h1")!.textContent = title;
        write("strip", gone && !looking ? "" : controls(version));
        text = write("text", body(version), before ? used() : "");
        const now = text?.querySelector<HTMLElement>("[data-reference-text]");
        if (now && before) {
          const old = document.createElement("div");
          old.innerHTML = preview(before.file);
          markChanges(old, now);
        }
        // The title stands at the top of the page; content that opens with it does not say it again.
        const own = now?.querySelector<HTMLElement>(":scope > * > h1:first-child, :scope > h1:first-child");
        if (own?.textContent!.trim() === title.trim()) own.hidden = true;
        root.dataset.assistantContext = JSON.stringify({ plugin_id: "system.placement", object: { kind: PUSH_REFERENCE_KIND, id, title } });
      }
      const said = root.querySelector<HTMLElement>("[data-reference-problem]");
      if (said) molisWorkRequest.show(said, problem, t.text("workbench.publishing.could-not-read"));
    };
    let readSeq = 0;
    const load = async (uuid: string) => {
      if (opened.has(uuid) || versions.find(({ version }) => version.asset_uuid === uuid)?.withdrawn_at) return;
      const content = await host.ask<Opened>("open", { ...here, version_uuid: uuid }, { signal: life.signal, look: true });
      if (versions.find(({ version }) => version.asset_uuid === uuid)?.withdrawn_at) return;
      opened.set(uuid, content);
    };
    const read = async () => {
      const seq = ++readSeq;
      let target = "";
      try {
        const next = await host.ask<{ reference: PushReference; versions: PushReferenceVersion[] }>("reference", here, { signal: life.signal, look: true });
        if (life.signal.aborted || seq !== readSeq) return;
        ({ reference, versions } = next);
        // Withdrawn while it was open: its text goes from this page too.
        for (const { version, withdrawn_at } of versions) if (withdrawn_at) opened.delete(version.asset_uuid);
        if (looking && (looking === used() || !versions.some(({ version }) => version.asset_uuid === looking))) looking = "";
        problem = null;
        draw();
        if (looking) {
          try {
            await load(used());
          } catch (error) {
            if (life.signal.aborted) return;
            if (reference && (looking || used()) === used() && !opened.has(used())) {
              problem = error;
              draw();
              return;
            }
          }
        }
        target = looking || used();
        await load(target);
      } catch (error) {
        if (life.signal.aborted) return;
        if (target ? !reference || (looking || used()) !== target || opened.has(target) : seq !== readSeq) return;
        problem = error;
      }
      draw();
    };
    const look = async (uuid: string) => {
      const target = uuid || used();
      looking = target === used() ? "" : target;
      problem = null;
      draw();
      try {
        await load(target);
      } catch (error) {
        if (life.signal.aborted || !reference || (looking || used()) !== target || opened.has(target)) return;
        problem = error;
      }
      draw();
    };
    const use = async (uuid: string, undo = "") => {
      try {
        await host.ask("choose", { ...here, version_uuid: uuid });
        looking = "";
        await read();
        host.changed();
        const before = versions.find(({ version, withdrawn_at }) => version.asset_uuid === undo && !withdrawn_at);
        host.showToast(t.text("workbench.publishing.switched", { version: versionName({ version: reference!.version }) }), before ? { undo: () => void use(undo) } : {});
      } catch (error) {
        host.showToast(error, true);
        draw();
      }
    };
    const save = async () => {
      const uuid = looking || used();
      const asked: { readonly request_id: string; lost?: boolean } = copies.get(uuid) ?? { request_id: crypto.randomUUID() };
      copies.set(uuid, asked);
      try {
        const { open, title } = await host.ask<{ open: PlacementOpen; title: string }>("save-copy", { ...here, version_uuid: uuid, request_id: asked.request_id });
        copies.delete(uuid);
        host.showToast(t.text("workbench.publishing.copy-saved"));
        host.openCopy(open, title);
      } catch (error) {
        if ((error as { code?: string }).code === UI_HOST_CLIENT_CODES.outcomeUnknown) asked.lost = true;
        else {
          copies.delete(uuid);
          host.showToast(error, true);
        }
      }
      draw();
    };
    const openVersions = (anchor: HTMLElement) => {
      const menu = document.createElement("div");
      menu.className = "mw-menu publish-versions";
      menu.setAttribute("popover", "auto");
      menu.setAttribute("role", "menu");
      menu.ariaLabel = t.text("workbench.publishing.versions");
      let picked = false;
      for (const { version, published_at, withdrawn_at } of versions) {
        menu.insertAdjacentHTML(
          "beforeend",
          renderMenuItem({ label: versionHeading({ version }), shortcut: withdrawn_at ? t.text("workbench.publishing.withdrawn") : version.asset_uuid === used() ? t.text("workbench.publishing.in-use") : day(published_at) }),
        );
        const item = menu.lastElementChild as HTMLElement;
        item.role = "menuitemradio";
        item.ariaChecked = String(version.asset_uuid === (looking || used()));
        item.onclick = () => {
          picked = true;
          menu.hidePopover();
          void look(version.asset_uuid);
        };
      }
      document.body.append(menu);
      menu.showPopover();
      const box = anchor.getBoundingClientRect();
      menu.style.left = Math.max(10, Math.min(box.right - menu.offsetWidth, innerWidth - menu.offsetWidth - 10)) + "px";
      menu.style.top = box.bottom + 5 + "px";
      anchor.ariaExpanded = "true";
      menu.querySelector("button")?.focus();
      let outside = false;
      const onPointerDown = (event: PointerEvent) => {
        if (!menu.contains(event.target as Node)) outside = true;
      };
      document.addEventListener("pointerdown", onPointerDown, true);
      menu.addEventListener("toggle", (event) => {
        if (event.newState !== "closed") return;
        document.removeEventListener("pointerdown", onPointerDown, true);
        const hadFocus = menu.contains(document.activeElement);
        menu.remove();
        anchor.ariaExpanded = "false";
        if (!picked && !outside && (hadFocus || document.activeElement === document.body) && anchor.isConnected) {
          anchor.focus({ preventScroll: true });
        }
      });
      menu.addEventListener("keydown", (event) => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          menu.hidePopover();
          if (anchor.isConnected) anchor.focus({ preventScroll: true });
          return;
        }
        if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;
        const items = [...menu.querySelectorAll("button")];
        event.preventDefault();
        items[(items.indexOf(document.activeElement as HTMLButtonElement) + (event.key === "ArrowDown" ? 1 : items.length - 1)) % items.length]?.focus();
      });
    };
    root.addEventListener(
      "click",
      (event) => {
        const button = (event.target as Element).closest<HTMLButtonElement>("[data-reference]");
        if (!button) return;
        switch (button.dataset.reference) {
          case "versions":
            return openVersions(button);
          case "look":
            return void look(button.dataset.version ?? used());
          case "again":
            problem = null;
            draw();
            return void read();
          case "related":
            return host.open(opened.get(looking || used())!.related![Number(button.dataset.at)]!);
          case "switch":
            button.disabled = true;
            parts.delete("strip");
            return void use(looking, used());
          case "copy":
            button.disabled = true;
            parts.delete("strip");
            parts.delete("head");
            return void save();
        }
      },
      { signal: life.signal },
    );
    root.addEventListener(
      "change",
      (event) => {
        if (!(event.target as HTMLElement).matches("[data-reference-mark]")) return;
        marking = (event.target as HTMLInputElement).checked;
        draw();
        root.querySelector<HTMLElement>("[data-reference-mark]")?.focus();
      },
      { signal: life.signal },
    );
    draw();
    void read();
    return { root, read, dispose: () => life.abort() };
  };

  return {
    /** The references open in tabs now, each with the place its tab shows. */
    sync(open: readonly { readonly id: string; readonly root: HTMLElement }[]) {
      for (const [id, one] of pages)
        if (!open.some((tab) => tab.id === id && tab.root === one.root)) {
          one.dispose();
          pages.delete(id);
        }
      for (const { id, root } of open) if (!pages.has(id)) pages.set(id, page(root, id));
    },
    read: () => pages.forEach((one) => void one.read()),
  };
}
