import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/partition-scope";
import { PUSH_REFERENCE_KIND } from "@molis-ai/molis-work-contracts/platform/push-publication";
import type {
  PlacedObject,
  PlacementDescription,
  PlacementRelatedItem,
} from "@molis-ai/molis-work-contracts/services/placement";
import { openReference } from "../publishing/personal.js";
import { anchorRect } from "./pane-messages.js";
import {
  domNode,
  ghostButton,
  openPlacementDialog,
  titledNode,
  type PlacementCtx,
  type PlacementFollowUp,
} from "./placement-dialogs.js";
import type { PlacementHost } from "./ports.js";

type ReviewRef = { id: string; version: string };
interface ReviewResult {
  record: { reference: ReviewRef; decision: string; effect_settled: boolean; effect_error?: string };
  result: { binding_id: string; decision: string; snapshot_digest?: string };
}

const INTERACTIVE = "button, a[href], input, textarea, select, [contenteditable=true], [role=button]";
const PRESSABLE =
  "button, a[href], select, [role=button], input:is([type=button], [type=submit], [type=checkbox], [type=radio])";

export function createPlacementCards(readText: PlacementHost["translate"]) {
  const region = domNode("div", undefined, "placement-toasts");
  region.setAttribute("role", "status");
  region.setAttribute("aria-live", "polite");
  document.body.append(region);
  // Cards sit over the bottom of the stage, where plugins keep their composers: once the person moves on (types somewhere,
  // or presses outside a card) the informational ones step aside. Errors, and cards that hold something for the person (`stay`), stay
  // until closed. A plugin focusing a field does not count.
  const cards = new Map<HTMLElement, { shownAt: number; onDismiss?: () => void }>();
  const settle = (event: Event) => {
    if ((event.target as Element | null)?.closest?.(".placement-toasts")) return;
    // Focusing a pane can show a new Undo before the frame reports the press that focused it.
    const at = event.type === "molis:surface-interaction" ? (event as CustomEvent<unknown>).detail : undefined;
    for (const [item, { shownAt }] of cards) {
      if (item.dataset.mwState === "failed" || item.dataset.mwState === "waiting") continue;
      if (typeof at !== "number" || at > shownAt) item.remove();
    }
  };
  window.addEventListener("molis:surface-interaction", settle);
  document.addEventListener("input", settle, true);
  document.addEventListener("pointerdown", settle, true);
  // A card's buttons never sit on the stage's own controls (a composer's send button on a phone): when one would cover a
  // button or field underneath, the cards rise above it; with no room left they go to the top.
  const coveredLift = (selector: string) => {
    let lift = 0;
    region.querySelectorAll("button").forEach((button) => {
      const rect = button.getBoundingClientRect();
      if (!rect.width) return;
      for (const [x, y] of [
        [rect.left + 2, rect.top + 2],
        [rect.right - 2, rect.top + 2],
        [rect.left + 2, rect.bottom - 2],
        [rect.right - 2, rect.bottom - 2],
      ]) {
        const under = document.elementsFromPoint(x, y).find((element) => !region.contains(element));
        const control = under && under.closest ? under.closest<HTMLElement>(selector) : null;
        if (control) lift = Math.max(lift, innerHeight - control.getBoundingClientRect().top + 8);
      }
    });
    return lift;
  };
  // A card about something that just arrived stands above it whole (`data-clear-of`), not only its buttons.
  const above = () =>
    Math.max(
      0,
      ...[...region.children].map((item) => {
        const arrived = (item as HTMLElement).dataset.clearOf;
        const box = arrived && document.querySelector(arrived)?.getBoundingClientRect();
        return box && box.height ? innerHeight - box.top + 8 : 0;
      }),
    );
  const place = (selector: string) => {
    const floor = above();
    region.style.bottom = floor ? floor + "px" : "";
    region.classList.remove("is-top");
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const lift = coveredLift(selector);
      if (!lift) return true;
      if (lift > innerHeight - 160) {
        region.style.bottom = "";
        region.classList.add("is-top");
        return !coveredLift(selector);
      }
      region.style.bottom = lift + "px";
    }
    return !coveredLift(selector);
  };
  const clearControls = () => {
    if (!region.children.length) {
      region.style.bottom = "";
      region.classList.remove("is-top");
      return;
    }
    if (!place(INTERACTIVE) && !place(PRESSABLE)) {
      region.style.bottom = "";
      region.classList.remove("is-top");
    }
  };
  const releaseCards = (leaving: boolean) => {
    for (const [item, { onDismiss }] of cards) {
      if (!leaving && region.contains(item)) continue;
      cards.delete(item);
      onDismiss?.();
    }
  };
  new MutationObserver(() => {
    releaseCards(false);
    clearControls();
  }).observe(region, { childList: true });
  window.addEventListener("pagehide", (event) => {
    if (!event.persisted) releaseCards(true);
  });
  window.addEventListener("resize", () => clearControls());
  const watchedModals = new WeakSet<HTMLElement>();
  const mountRegion = (closing?: HTMLElement) => {
    // An open modal puts the rest of the page out of reach: the cards move into it, where their buttons can be pressed,
    // and move back to the next open modal or document.body when it closes so live Undo toasts survive.
    const home =
      [...document.querySelectorAll<HTMLElement>("dialog:modal")].filter((node) => node !== closing).at(-1) ??
      document.body;
    if (region.parentElement !== home) home.append(region);
    if (home !== document.body && !watchedModals.has(home)) {
      watchedModals.add(home);
      home.addEventListener(
        "close",
        () => {
          watchedModals.delete(home);
          if (region.parentElement === home) {
            mountRegion(home);
            clearControls();
          }
        },
        { once: true },
      );
    }
  };
  const card = (
    title: string,
    detail: unknown,
    actions: PlacementFollowUp[] | null,
    tone: string,
    onDismiss?: () => void,
  ) => {
    // The one toast (.mw-toast), here with a title, a line and its follow-ups; done and failed carry their mark.
    const item = domNode(
      "div",
      undefined,
      "mw-toast placement-toast" + (tone ? " placement-toast--" + tone : "") + (tone === "error" ? " is-error" : ""),
    );
    if (tone) item.dataset.mwState = tone === "error" ? "failed" : tone === "stay" ? "waiting" : "done";
    const text = domNode("div", undefined, "placement-toast-text");
    text.append(domNode("strong", title));
    if (detail) {
      const line = domNode("small");
      if (typeof detail === "string") line.textContent = detail;
      else molisWorkRequest.show(line, detail);
      text.append(line);
    }
    item.append(text);
    for (const action of actions || []) {
      const button = domNode(
        "button",
        action.label,
        "mw-toast__action" + (action.primary ? " mw-toast__action--primary" : ""),
      );
      button.type = "button";
      button.addEventListener("click", () => {
        item.remove();
        action.run();
      });
      item.append(button);
    }
    const close = domNode("button", "×", "mw-toast__action placement-toast-close");
    close.type = "button";
    close.setAttribute("aria-label", readText("workbench.placement.dismiss"));
    close.addEventListener("click", () => item.remove());
    item.append(close);
    mountRegion();
    cards.set(item, { shownAt: performance.timeOrigin + performance.now(), onDismiss });
    region.append(item);
    while (region.children.length > 3) (region.querySelector(".placement-toast:not(.placement-toast--stay)") ?? region.firstElementChild!).remove();
    if (tone === "stay") return item;
    const timer = setTimeout(() => item.remove(), actions && actions.length ? 14000 : 7000);
    // Reaching for one of its buttons keeps the card (its text lets clicks through, so it gets no pointer events itself).
    item
      .querySelectorAll("button")
      .forEach((button) => button.addEventListener("pointerenter", () => clearTimeout(timer), { once: true }));
    return item;
  };
  return { region, card, clearControls };
}

function appendPanelAssociationRow(
  list: HTMLElement,
  link: PlacementDescription["associations"][number],
  env: PlacementCtx,
  closePanel: () => void,
) {
  const { t: readText, here, desc: describe, open: openObject, api, dirty: invalidate, draw: repaint, card } = env;
  const row = domNode("div", undefined, "placement-panel-link");
  row.append(domNode("span", link.label));
  const target = link.target;
  if (target.kind === "object" && target.object.kind === PUSH_REFERENCE_KIND && target.object.project_id === here()) {
    const open = ghostButton(readText("common.control.open"));
    open.onclick = () => {
      closePanel();
      openReference(target.object.id, target.title);
    };
    row.append(open);
  } else if (target.kind === "object" && target.state === "ok" && target.location) {
    const open = ghostButton(readText("common.control.open"));
    open.onclick = async () => {
      closePanel();
      try {
        const other = await describe(target.object, true);
        openObject(other.open!, other.title);
      } catch (error) {
        card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
      }
    };
    row.append(open);
  } else if (target.kind === "project") {
    const go = ghostButton(readText("workbench.placement.go-project"));
    go.onclick = () => location.assign("/projects/" + encodeURIComponent(target.project_id) + "/");
    row.append(go);
  } else if (target.kind === "attached" && (target.project_id || null) === here()) {
    const open = ghostButton(readText("common.control.open"));
    open.onclick = async () => {
      closePanel();
      try {
        const other = await describe({ ...target.object, project_id: target.project_id }, true);
        if (other.open) openObject(other.open, other.title || target.title);
      } catch (error) {
        card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
      }
    };
    row.append(open);
  }
  if (link.removable && link.key) {
    const remove = ghostButton(readText("workbench.placement.remove-link"));
    remove.onclick = async () => {
      try {
        await api("unlink", { key: link.key });
        invalidate();
        closePanel();
        repaint();
        card(
          readText("workbench.placement.link-removed"),
          readText("workbench.placement.only-link-was-removed-item-itself-its-copies"),
          [],
          "done",
        );
      } catch (error) {
        card(readText("workbench.placement.couldn-t-remove-link"), error, [], "error");
      }
    };
    row.append(remove);
  }
  list.append(row);
}

function buildPanelActions(view: PlacementDescription, env: PlacementCtx, closePanel: () => void) {
  const { t: readText, here } = env;
  const actions = domNode("div", undefined, "placement-panel-actions");
  const addAction = (name: string, label: string, run: () => void, enabled: boolean, why: string) => {
    const button = domNode("button", label, "mw-btn mw-btn--secondary mw-btn--sm");
    button.type = "button";
    button.dataset.placementAction = name;
    button.disabled = !enabled;
    if (!enabled && why) button.title = why;
    button.onclick = () => {
      closePanel();
      run();
    };
    actions.append(button);
  };
  if (view.state === "ok") {
    // A plugin's object of the person's own reaches a project as a version they publish, or by moving there (publish-and-reference §1).
    const publish = env.pub(view),
      own = view.location?.kind === "personal" && (view.can.move || publish);
    if (publish) addAction("publish", readText("workbench.publishing.publish-to"), publish, true, "");
    if (!own)
      addAction(
        "use-in-project",
        readText("workbench.placement.use-project"),
        () => void env.use(view),
        view.can.use_in_project,
        readText("workbench.placement.no-other-projects-yet"),
      );
    addAction(
      "move",
      readText("workbench.placement.move"),
      () => void env.move(view, "move"),
      view.can.move,
      readText("workbench.placement.items-plugin-can-t-be-moved-yet"),
    );
    if (!own)
      addAction(
        "copy",
        readText("workbench.placement.copy"),
        () => void env.move(view, "copy"),
        view.can.copy,
        readText("workbench.placement.items-plugin-can-t-be-copied-elsewhere-yet"),
      );
    addAction(
      "attach",
      readText("workbench.placement.attach-to"),
      () => void env.bind(view),
      Boolean(view.object.project_id || here()),
      readText("workbench.placement.open-project-personal-space-first"),
    );
    if (here() && here() !== PERSONAL_SPACE_PROJECT_ID) {
      addAction(
        "put-in-item",
        readText("workbench.placement.put-in-item"),
        () =>
          document.dispatchEvent(
            new CustomEvent("molis-work:work-item-hold-open", {
              detail: { subject: { kind: view.object.kind, id: view.object.id }, title: view.title, mode: "hold" },
            }),
          ),
        true,
        "",
      );
      if (env.hasKind(view.object.kind)) {
        addAction(
          "make-work-item",
          readText("workbench.placement.make-work-item"),
          () =>
            document.dispatchEvent(
              new CustomEvent("molis-work:work-item-hold-open", {
                detail: { subject: { kind: view.object.kind, id: view.object.id }, title: view.title, mode: "as-item" },
              }),
            ),
          true,
          "",
        );
      }
    }
  }
  return actions;
}

export function createPlacementPanel(env: PlacementCtx) {
  const { t: readText, desc: describe, card } = env;
  let panel: HTMLElement | null = null,
    panelAnchor: HTMLElement | null = null,
    lastPanelAnchor: HTMLElement | null = null,
    panelSeq = 0;
  const closePanel = (restore = false) => {
    panelSeq += 1;
    const back = restore ? panelAnchor : null;
    panelAnchor = null;
    if (panel) {
      const hadFocus = panel.contains(document.activeElement);
      panel.remove();
      panel = null;
      if (back && hadFocus && back.isConnected) back.focus({ preventScroll: true });
    }
  };
  document.addEventListener(
    "pointerdown",
    (event) => {
      if (
        panel &&
        !panel.contains(event.target as HTMLElement) &&
        !(event.target as HTMLElement).closest<HTMLElement>(".placement-bar")
      )
        closePanel(false);
    },
    true,
  );
  document.addEventListener("keydown", (event) => {
    if (event.key === "Escape" && panel) {
      event.preventDefault();
      event.stopPropagation();
      closePanel(true);
    }
  });
  const openPanel = async (anchor: HTMLElement, object: PlacedObject) => {
    closePanel(false);
    panelAnchor = lastPanelAnchor = anchor;
    const seq = ++panelSeq;
    // Measured now: the bar may be repainted (and this node replaced) while the description loads.
    const { left, bottom } = anchorRect(anchor);
    let view;
    try {
      view = await describe(object, true);
    } catch (error) {
      if (seq === panelSeq) card(readText("workbench.placement.couldn-t-do-that-right-now"), error, [], "error");
      return;
    }
    if (seq !== panelSeq) return;
    panel = domNode("section", undefined, "placement-panel mw-menu");
    panel.setAttribute("role", "dialog");
    panel.setAttribute("aria-label", readText("workbench.placement.where-lives"));
    panel.style.left = Math.max(8, Math.min(left, innerWidth - 400)) + "px";
    // In a short window the panel ends at the window's edge and scrolls, so its last actions stay reachable.
    const top = Math.min(bottom + 8, innerHeight - 120);
    panel.style.top = top + "px";
    panel.style.maxHeight = innerHeight - Math.max(top + 8, 80) + "px";
    panel.append(domNode("h2", view.title, "placement-panel-title"));
    if (view.state !== "ok")
      panel.append(
        domNode("p", view.reason || readText("workbench.placement.can-t-read-right-now-2"), "placement-panel-warning"),
      );
    const facts = domNode("dl", undefined, "placement-panel-facts");
    const fact = (label: string, value: string) => facts.append(domNode("dt", label), domNode("dd", value));
    if (view.location) {
      fact(readText("workbench.placement.where-lives-2"), view.location.title);
      fact(
        readText("workbench.placement.who-can-see"),
        view.location.kind === "personal"
          ? readText("workbench.placement.only-assistants-runtimes-workflows-projects-can-t-read")
          : readText("workbench.placement.assistants-runtimes-workflows-authorized-clients-project"),
      );
    }
    if (view.moved_from) fact(readText("workbench.placement.previously"), view.moved_from.title);
    panel.append(facts, domNode("h3", readText("workbench.placement.linked-work")));
    const list = domNode("div", undefined, "placement-panel-links");
    if (view.associations_partial) {
      const line = domNode("p", readText("workbench.placement.links-unread") + " ", "placement-panel-warning");
      const again = domNode("button", readText("common.control.retry"), "mw-btn mw-btn--link");
      again.setAttribute("type", "button");
      again.addEventListener("click", () => void openPanel(anchor, object));
      line.append(again);
      list.append(line);
    } else if (!view.associations.length)
      list.append(
        domNode("p", readText("workbench.placement.none-yet-that-s-fine-can-organize-later"), "placement-panel-empty"),
      );
    for (const link of view.associations) appendPanelAssociationRow(list, link, env, () => closePanel());
    panel.append(
      list,
      buildPanelActions(view, env, () => closePanel()),
    );
    document.body.append(panel);
    panel.querySelector("button")?.focus();
  };
  return {
    openPanel,
    getState: () => ({ el: panel, anchor: lastPanelAnchor }),
  };
}

function openSourceReviewDialog(
  env: PlacementCtx,
  row: HTMLElement,
  state: HTMLElement,
  actions: HTMLElement,
  review: HTMLButtonElement,
  remove: HTMLButtonElement,
  object: PlacedObject,
  view: PlacementDescription,
  digest: string,
  readRevision: string,
  bindingId: string,
  reviewAction: string,
  normalState: string,
) {
  const { t: readText, route, dirty: invalidate } = env;
  const latestDigest = "sha256:" + readRevision;
  const detail = domNode(
    "p",
    readText("workbench.placement.source-versions", {
      previous: digest.slice(7, 15),
      current: readRevision.slice(0, 8),
    }),
  );
  const open = ghostButton(readText("workbench.placement.source-open")),
    unlink = ghostButton(readText("common.source-review.remove"));
  open.dataset.placementSourceOpen = "";
  unlink.dataset.placementSourceRemove = "";
  let decision = "adopt_latest",
    reference: ReviewRef | undefined;
  const requestKeys = new Map<string, string>();
  const post = <T>(path: string, body: unknown) =>
    molisWorkRequest<T>(route("/api/project-approvals/" + path), {
      body,
      fallback: readText("workbench.placement.source-review-failed"),
    });
  const shell = openPlacementDialog(
    env,
    readText("workbench.placement.source-review"),
    readText("workbench.placement.source-review-hint"),
    [detail, open],
    readText("common.source-review.adopt"),
    async () => {
      unlink.disabled = true;
      try {
        if (!reference)
          ({ reference } = await post<{ reference: ReviewRef }>("request", {
            action: JSON.parse(reviewAction),
            request_id: bindingId,
            // The owner's own part of the draft (which of its objects) rides on the row; placement adds the two versions.
            draft: {
              ...JSON.parse(row.dataset.placementSourceReviewDraft || "{}"),
              expected_old_digest: digest,
              observed_new_digest: latestDigest,
            },
          }));
        if (!requestKeys.has(decision)) requestKeys.set(decision, crypto.randomUUID());
        if (!shell.isConnected || !shell.open || !row.isConnected) return;
        const { record, result } = await post<ReviewResult>("decide", {
          reference,
          choice_id: decision,
          request_key: requestKeys.get(decision),
        });
        if (
          record?.reference?.id !== reference.id ||
          record.reference.version !== reference.version ||
          record.decision !== decision ||
          record.effect_settled === false ||
          record.effect_error ||
          result?.binding_id !== bindingId ||
          result.decision !== decision ||
          (decision === "adopt_latest" && result.snapshot_digest !== latestDigest)
        ) {
          throw new Error(readText("workbench.placement.source-review-failed"));
        }
        invalidate();
        if (decision === "remove") {
          row.remove();
          return;
        }
        row.dataset.placementInputDigest = latestDigest;
        delete row.dataset.sourceReviewPending;
        state.textContent = normalState + " · " + readText("workbench.placement.source-reviewed");
        review.remove();
        actions.append(remove);
      } finally {
        unlink.disabled = false;
      }
    },
  );
  open.onclick = () => {
    shell.close();
    document.dispatchEvent(
      new CustomEvent("molis:side-open", {
        cancelable: true,
        detail: {
          tab: "files",
          target: { subject: { kind: object.kind, id: object.id }, title: view.title },
          focus: true,
        },
      }),
    );
  };
  const submit = shell.querySelector<HTMLButtonElement>("[data-placement-confirm]")!;
  submit.onclick = () => {
    decision = "adopt_latest";
  };
  unlink.onclick = () => {
    decision = "remove";
    submit.form!.requestSubmit();
  };
  submit.before(unlink);
}

export function paintPlacementMaterials(env: PlacementCtx, container: ParentNode = document) {
  const { t: readText, route, here, api, desc: describe, dirty: invalidate, open: openObject, card } = env;
  container.querySelectorAll<HTMLElement>("[data-placement-material]:not([data-placement-filled])").forEach((row) => {
    row.dataset.placementFilled = "1";
    const state = row.querySelector<HTMLElement>("[data-placement-material-state]")!,
      actions = row.querySelector<HTMLElement>(".placement-linked-material-actions")!;
    const object = { kind: row.dataset.placementKind!, id: row.dataset.placementId!, project_id: here()! };
    void describe(object, false)
      .then((view) => {
        const where = view.location ? view.location.title : "";
        state.textContent =
          view.state === "ok"
            ? (view.plugin ? view.plugin.title + " · " : "") +
              readText("workbench.placement.place", { place: where }) +
              (view.moved_from
                ? " · " + readText("workbench.placement.moved-place-2", { place: view.moved_from.title })
                : "")
            : view.state === "missing"
              ? readText("workbench.placement.original-was-deleted")
              : view.reason || readText("workbench.placement.can-t-read-right-now-2");
        row.classList.toggle("is-gone", view.state !== "ok");
        const remove = ghostButton(
          view.state === "ok" ? readText("workbench.placement.remove-link") : readText("workbench.placement.clean-up"),
        );
        // A project-folder file the target follows: what was read when it was taken is compared with the file now (SSC-28).
        const digest = row.dataset.placementInputDigest;
        if (view.state === "ok" && object.kind === "workspace_file" && digest !== undefined) {
          if (!digest) state.textContent += " · " + readText("workbench.placement.content-not-checked");
          else
            void molisWorkRequest<{ state: string; comparable: boolean; read_revision: string }>(
              route("/api/materials/read"),
              {
                body: {
                  ref: {
                    subject: { kind: object.kind, id: object.id },
                    pin: { mode: "current", read_revision: digest.slice(7) },
                  },
                  mode: "head",
                },
                fallback: "",
              },
            )
              .then((read) => {
                if (read.state !== "changed") return;
                const bindingId = row.dataset.placementInputBinding,
                  reviewAction = row.dataset.placementSourceReviewAction;
                if (!bindingId || !reviewAction || !read.comparable || !/^[0-9a-f]{64}$/.test(read.read_revision)) {
                  state.textContent += " · " + readText("workbench.placement.changed");
                  return;
                }
                const normalState = state.textContent;
                const review = ghostButton(readText("workbench.placement.source-review"));
                review.dataset.placementSourceReview = "";
                row.dataset.sourceReviewPending = "1";
                state.append(" · ", domNode("strong", readText("workbench.placement.changed-needs-review")));
                actions.prepend(review);
                remove.remove();
                review.onclick = () =>
                  openSourceReviewDialog(
                    env,
                    row,
                    state,
                    actions,
                    review,
                    remove,
                    object,
                    view,
                    digest,
                    read.read_revision,
                    bindingId,
                    reviewAction,
                    normalState,
                  );
              })
              .catch(() => {});
        }
        if (view.state === "ok" && view.open) {
          const open = ghostButton(readText("common.control.open"));
          open.onclick = () => openObject(view.open!, view.title);
          actions.append(open);
        }
        remove.onclick = async () => {
          try {
            await api("unlink", {
              key: JSON.stringify([
                "attached",
                here(),
                row.dataset.placementTargetKind,
                row.dataset.placementTargetId,
                row.dataset.placementKind,
                row.dataset.placementId,
              ]),
            });
            row.remove();
            invalidate();
            card(
              readText("workbench.placement.link-removed"),
              readText("workbench.placement.only-entry-was-removed"),
              [],
              "done",
            );
          } catch (error) {
            card(readText("workbench.placement.couldn-t-remove-link"), error, [], "error");
          }
        };
        actions.append(remove);
      })
      .catch((error) => molisWorkRequest.show(state, error));
  });
  // Versions the materials service fixed for a target: only whether the person can still read each is asked, never where it was.
  const fixed = [...container.querySelectorAll<HTMLElement>("[data-placement-snapshot]:not([data-placement-filled])")];
  if (!fixed.length) return;
  fixed.forEach((row) => {
    row.dataset.placementFilled = "1";
  });
  const versions = fixed.map((row) =>
    row.dataset.placementSnapshot ? { version_uuid: row.dataset.placementSnapshot } : null,
  );
  void molisWorkRequest<{ items: { ref: unknown }[] }>(route("/api/materials/pinned"), {
    body: { versions: versions.filter(Boolean) },
    fallback: readText("workbench.placement.can-t-read-right-now-2"),
  })
    .then(({ items }) => {
      let at = 0;
      fixed.forEach((row, index) => {
        const found = versions[index] ? items[at++] : null,
          gone = !found || !found.ref;
        row.classList.toggle("is-gone", gone);
        row.querySelector<HTMLElement>("[data-placement-snapshot-state]")!.textContent = gone
          ? readText("workbench.placement.unreadable")
          : "";
      });
    })
    .catch((error) => {
      fixed.forEach((row) =>
        molisWorkRequest.show(row.querySelector<HTMLElement>("[data-placement-snapshot-state]")!, error),
      );
    });
}

export async function paintPlacementRelated(env: PlacementCtx, onReadAt: (at: number) => void, attempt = 0) {
  const { t: readText, here, api, open: openObject, card } = env;
  const box = document.querySelector<HTMLElement>("[data-placement-related]");
  if (!box || !here() || here() === PERSONAL_SPACE_PROJECT_ID) return;
  onReadAt(Date.now());
  let items: PlacementRelatedItem[] = [];
  try {
    items =
      (await api<{ items: PlacementRelatedItem[] }>("related?project_id=" + encodeURIComponent(here()!))).items || [];
  } catch {
    if (attempt < 2) setTimeout(() => void paintPlacementRelated(env, onReadAt, attempt + 1), 1500);
    return;
  }
  box.textContent = "";
  box.hidden = !items.length;
  if (!items.length) return;
  box.append(domNode("h3", readText("workbench.placement.linked-materials-used-project-still-stored-where-they")));
  for (const item of items) {
    const row = domNode("div", undefined, "placement-related-row" + (item.state === "ok" ? "" : " is-gone"));
    const text = domNode("div");
    text.append(titledNode("strong", item.title));
    const where = item.location ? item.location.title : "";
    const source =
      (item.plugin ? item.plugin.title + " · " : "") +
      (item.state === "ok"
        ? (where ? readText("workbench.placement.place", { place: where }) : "") +
          (item.location && item.location.kind === "personal"
            ? " · " + readText("workbench.placement.only-can-open")
            : "")
        : item.reason || readText("workbench.placement.can-t-read-right-now-2"));
    text.append(titledNode("small", source));
    const actions = domNode("span", undefined, "placement-related-actions");
    if (item.state === "ok" && item.open) {
      const open = ghostButton(readText("common.control.open"));
      open.dataset.placementOpen = item.object.id;
      open.onclick = () => openObject(item.open!, item.title);
      actions.append(open);
    } else {
      actions.append(
        domNode(
          "span",
          item.state === "missing"
            ? readText("workbench.placement.original-was-deleted")
            : readText("workbench.placement.can-t-read-right-now-2"),
          "mw-status mw-status--" + (item.state === "missing" ? "blocked" : "attention"),
        ),
      );
    }
    const remove = ghostButton(
      item.state === "ok" ? readText("workbench.placement.remove-link") : readText("workbench.placement.clean-up"),
    );
    remove.onclick = async () => {
      try {
        await api("unlink", { key: item.key });
        row.remove();
        if (!box.querySelector<HTMLElement>(".placement-related-row")) box.hidden = true;
        card(
          item.state === "ok"
            ? readText("workbench.placement.link-removed")
            : readText("workbench.placement.link-cleaned-up"),
          readText("workbench.placement.only-link-record-was-removed-item-itself-unaffected"),
          [],
          "done",
        );
      } catch (error) {
        card(readText("workbench.placement.couldn-t-remove-link"), error, [], "error");
      }
    };
    actions.append(remove);
    row.append(text, actions);
    box.append(row);
  }
}
