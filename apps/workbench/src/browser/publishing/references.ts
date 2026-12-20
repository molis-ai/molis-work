import type { PushReference } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type { PlacementOpen } from "@molis-ai/molis-work-contracts/services/placement";
import type { ShellUi } from "../shell/ports.js";
import { loadPublishing } from "./loader.js";
import { latestRead, onPublishingChanged, publishingRequest, type DirectoryPublishing, type PublishingHost } from "./ports.js";

/** The owner name of a reference's page among the tabs (`[data-system-view-owner]`, drawn by the server in a project). */
const PAGES = "reference";

export const openReference = (id: string, title: string) =>
  void document.dispatchEvent(new CustomEvent("molis-work:system-view-open", { detail: { owner: PAGES, id, title } }));

/**
 * What the person published to this project (decision 105): its own group in the directory whatever plugin is in front, and a dot on the
 * directory's switch while a newer version waits to be looked at. A project with nothing published to it has no group; one that could not
 * be read says so.
 */
export function mountProjectReferences(
  host: Pick<PublishingHost, "route" | "changed" | "showToast"> & {
    readonly projectId: string;
    readonly renderFilePreview: ShellUi["renderFilePreview"];
    openCopy(open: PlacementOpen, title: string): void;
  },
): DirectoryPublishing | null {
  if (!document.querySelector(`[data-system-view-owner="${PAGES}"]`)) return null;
  const t = globalThis.t,
    ask = publishingRequest(host.route),
    toggle = document.querySelector<HTMLElement>("[data-directory-toggle]");
  type ReferencePages = ReturnType<Awaited<ReturnType<typeof loadPublishing>>["mountReferencePages"]>;
  let references: readonly PushReference[] | null = null,
    unreadable = false,
    front = "",
    pages: ReferencePages | null = null,
    mounting: Promise<ReferencePages> | null = null;

  const referenceReads = latestRead();
  const read = async () => {
    const { signal, isCurrent } = referenceReads.begin();
    try {
      const next = await ask<{ references: PushReference[] }>("references", { project_id: host.projectId }, { signal, look: true });
      if (!isCurrent()) return;
      references = next.references;
      unreadable = false;
    } catch {
      if (!isCurrent()) return;
      unreadable = true;
    }
    const news = references?.some(({ state }) => state === "newer_available") ?? false;
    toggle?.toggleAttribute("data-news", news);
    document.querySelector("[data-workspace]")?.toggleAttribute("data-has-references", Boolean(references?.length));
    host.changed();
  };
  const open = (reference: PushReference) => openReference(reference.reference_id, reference.version.snapshot.title);

  const currentTabs = () =>
    [...document.querySelectorAll<HTMLElement>(`[data-system-owner="${PAGES}"]`)].map((root) => ({ id: root.dataset.systemItem!, root }));
  const mount = () =>
    (mounting ??= loadPublishing()
      .then((client) => {
        const mounted = client.mountReferencePages({
          ask,
          projectId: host.projectId,
          renderFilePreview: host.renderFilePreview,
          showToast: host.showToast,
          openCopy: host.openCopy,
          open,
          changed: () => void read(),
        });
        pages = mounted;
        return mounted;
      })
      .catch((error) => {
        mounting = null;
        throw error;
      }));

  const show = async () => {
    let mounted = pages;
    if (!mounted) {
      if (!mounting && !currentTabs().length) return;
      try {
        mounted = await mount();
      } catch {
        for (const { root } of currentTabs()) root.innerHTML = `<p class="publish-failed" role="alert">${t("workbench.publishing.could-not-open")}</p>`;
        return;
      }
    }
    mounted.sync(currentTabs());
  };
  document.addEventListener("molis-work:system-view-changed", (event) => {
    const { active } = (event as CustomEvent<{ active: { owner: string; id: string } | null }>).detail;
    front = active?.owner === PAGES ? active.id : "";
    host.changed();
    void show();
  });
  void show();
  onPublishingChanged(() => {
    void read();
    pages?.read();
  });
  setTimeout(() => void read(), 800);

  return {
    groups: () =>
      references?.length || unreadable
        ? [
            {
              label: t.text("workbench.publishing.from-personal"),
              icon: "home",
              attrs: { "data-directory-references": "" },
              rows: [
                ...(unreadable ? [{ label: t.text("workbench.directory.unreadable"), attrs: { "data-directory-references-retry": "" } }] : []),
                ...[...(references ?? [])]
                  .sort((one, other) => Number(other.state === "newer_available") - Number(one.state === "newer_available"))
                  .map(({ reference_id, state, version }) => ({
                    label: version.snapshot.title.trim() || t.text("workbench.index.untitled"),
                    current: reference_id === front,
                    ...(state === "current" ? {} : { note: t.text(state === "withdrawn" ? "workbench.publishing.withdrawn" : "workbench.publishing.newer-short"), news: state === "newer_available" }),
                    attrs: { "data-directory-reference": reference_id },
                  })),
              ],
            },
          ]
        : [],
    row: () => ({}),
    act(target) {
      const { directoryReference: id } = target.dataset;
      if (target.hasAttribute("data-directory-references-retry")) {
        void read();
        return "stays";
      }
      if (!id && !target.hasAttribute("data-directory-references")) return null;
      const reference = id ? references?.find((one) => one.reference_id === id) : references?.[0];
      if (reference) open(reference);
      return "goes";
    },
    shown: () => void read(),
  };
}
