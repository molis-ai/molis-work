import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { frameLayout } from "./over-frame.js";
import type { FrameDown, FrameScope, FrameUp, PlacementMaterialAction, PlacementMaterialSpec, PlacementSnapshotSpec, PlacementUp } from "./types.js";

/** These declared slots contain public labels. Their panels and write controls remain in the trusted document. */
export function childPlacement(port: MessagePort, scope: FrameScope, route: (path: string) => string, takeCredential?: TakeInteractionCredential): void {
  const slots = new Map<number, HTMLElement>();
  const materials = new Map<number, HTMLElement>();
  const snapshots = new Map<number, HTMLElement>();
  let sequence = 0, matSequence = 0, shown = false, last = "", lastMatKey = "";

  const syncMaterials = () => {
    const matSpecs: PlacementMaterialSpec[] = [];
    const snapSpecs: PlacementSnapshotSpec[] = [];
    for (const [id, el] of materials) { if (!el.isConnected) materials.delete(id); }
    for (const [id, el] of snapshots) { if (!el.isConnected) snapshots.delete(id); }
    for (const row of document.querySelectorAll<HTMLElement>("[data-placement-material]")) {
      let id = Number(row.dataset.placementFrameId || 0);
      if (!id || !materials.has(id)) { id = ++matSequence; row.dataset.placementFrameId = String(id); materials.set(id, row); }
      matSpecs.push({
        id,
        kind: row.dataset.placementKind ?? "",
        objectId: row.dataset.placementId ?? "",
        targetKind: row.dataset.placementTargetKind ?? "",
        targetId: row.dataset.placementTargetId ?? "",
        ...(row.dataset.placementInputBinding !== undefined ? { bindingId: row.dataset.placementInputBinding } : {}),
        ...(row.dataset.placementInputDigest !== undefined ? { digest: row.dataset.placementInputDigest } : {}),
        ...(row.dataset.placementSourceReviewAction !== undefined ? { reviewAction: row.dataset.placementSourceReviewAction } : {}),
        ...(row.dataset.placementSourceReviewDraft !== undefined ? { reviewDraft: row.dataset.placementSourceReviewDraft } : {}),
      });
    }
    for (const row of document.querySelectorAll<HTMLElement>("[data-placement-snapshot]")) {
      let id = Number(row.dataset.placementFrameId || 0);
      if (!id || !snapshots.has(id)) { id = ++matSequence; row.dataset.placementFrameId = String(id); snapshots.set(id, row); }
      snapSpecs.push({ id, snapshot: row.dataset.placementSnapshot ?? "" });
    }
    const key = JSON.stringify([matSpecs, snapSpecs]);
    if (key !== lastMatKey) {
      lastMatKey = key;
      port.postMessage({ type: "placement-materials-sync", materials: matSpecs, snapshots: snapSpecs } satisfies FrameUp);
    }
  };

  const schedule = frameLayout(scope, { get size() { return shown ? slots.size : 0; } }, {
    anchors: () => [...slots.values()],
    measure() {
      const values = [...slots].map(([id, element]) => {
        if (!element.isConnected) { slots.delete(id); return null; }
        const rect = element.getBoundingClientRect();
        return { id, target: element.hasAttribute("data-placement-target"),
          saved: element.dataset.placementSaved !== "off", box: element.checkVisibility() ? { x: rect.x, y: rect.y, width: rect.width, height: rect.height } : null };
      }).filter(value => value !== null);
      if (!slots.size) schedule();
      const next = JSON.stringify(values);
      if (next !== last) { last = next; port.postMessage({ type: "placement-slots", slots: values } satisfies FrameUp); }
    },
  });
  scope.whenVisible(() => {
    shown = true;
    const collect = () => {
      const targets = new Set(document.querySelectorAll<HTMLElement>("[data-placement-slot],[data-placement-target]"));
      for (const [id, element] of slots) if (!targets.has(element)) slots.delete(id);
      const kept = new Set(slots.values());
      for (const element of targets) {
        if (!kept.has(element)) slots.set(++sequence, element);
      }
      syncMaterials();
      schedule();
    };
    const observer = new MutationObserver(changes => {
      if (changes.some(change => change.type === "childList" || (change.attributeName?.startsWith("data-placement-")
        && change.attributeName !== "data-placement-frame-id"))) collect();
    });
    observer.observe(document, { subtree: true, childList: true, attributes: true });
    last = ""; lastMatKey = "";
    collect();
    return () => { shown = false; observer.disconnect(); schedule(); };
  });

  scope.listen(port, "message", event => {
    const message = (event as MessageEvent<FrameDown>).data;
    if (message.type === "placement-label") {
      const element = slots.get(message.id); if (!element) return;
      element.innerHTML = message.html;
      if (element.hasAttribute("data-placement-target")) element.classList.add("placement-target");
      return;
    }
    if (message.type === "placement-material-update") {
      const row = (message.kind === "material" ? materials : snapshots).get(message.id);
      if (!row || !row.isConnected) return;
      if (message.removed) {
        row.remove();
        (message.kind === "material" ? materials : snapshots).delete(message.id);
        return;
      }
      if (message.filled) row.dataset.placementFilled = "1";
      row.classList.toggle("is-gone", message.gone);
      if (message.kind === "material") {
        if (message.digest !== undefined) row.dataset.placementInputDigest = message.digest;
        if (message.pendingReview) row.dataset.sourceReviewPending = "1";
        else delete row.dataset.sourceReviewPending;
        const state = row.querySelector<HTMLElement>("[data-placement-material-state]");
        if (state && message.stateHtml !== undefined) state.innerHTML = message.stateHtml;
        const actions = row.querySelector<HTMLElement>(".placement-linked-material-actions");
        if (actions && message.actions) {
          actions.replaceChildren(...message.actions.map(item => {
            const btn = document.createElement("button");
            btn.type = "button";
            btn.className = "mw-btn mw-btn--ghost mw-btn--sm";
            btn.textContent = item.label;
            btn.dataset.placementFrameAction = item.name;
            btn.dataset.placementFrameRow = String(message.id);
            if (item.name === "source-review") btn.dataset.placementSourceReview = "";
            return btn;
          }));
        }
      } else {
        const state = row.querySelector<HTMLElement>("[data-placement-snapshot-state]");
        if (state && message.stateHtml !== undefined) state.innerHTML = message.stateHtml;
      }
      return;
    }
    if (message.type === "placement-material-created") {
      const sections = [...document.querySelectorAll<HTMLElement>("[data-placement-linked-materials]")].filter(
        el => el.querySelector(`[data-placement-target-kind="${CSS.escape(message.targetKind)}"][data-placement-target-id="${CSS.escape(message.targetId)}"]`),
      );
      for (const section of sections) {
        const row = document.createElement("article");
        row.className = "placement-linked-material";
        row.dataset.placementMaterial = "";
        row.dataset.placementKind = message.kind;
        row.dataset.placementId = message.id;
        row.dataset.placementTargetKind = message.targetKind;
        row.dataset.placementTargetId = message.targetId;
        const copy = document.createElement("div");
        const strong = document.createElement("strong"); strong.textContent = message.title;
        const state = document.createElement("small"); state.dataset.placementMaterialState = ""; state.textContent = "…";
        copy.append(strong, state);
        const actions = document.createElement("span"); actions.className = "placement-linked-material-actions";
        row.append(copy, actions);
        let list = section.querySelector<HTMLElement>(".bound-list");
        if (!list) {
          list = document.createElement("div"); list.className = "bound-list";
          const empty = section.querySelector(".empty-row");
          if (empty) empty.replaceWith(list); else section.append(list);
        }
        list.prepend(row);
      }
      syncMaterials();
    }
  });

  scope.listen(document, "click", event => {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || event.defaultPrevented) return;
    // The error beside the location can have its own diagnostic-copy button. Only forward placement controls.
    const slotEl = target.closest(".placement-bar, [data-placement-part]")?.closest("[data-placement-slot]");
    const entry = slotEl ? [...slots].find(([, slot]) => slot === slotEl) : undefined;
    if (entry) {
      event.preventDefault();
      const credential = takeCredential?.();
      const part = target.closest<HTMLElement>("[data-placement-part]")?.dataset.placementPart;
      port.postMessage({ type: "placement-open", id: entry[0], ...(part ? { part } : {}), ...(credential ? { credential } : {}) } satisfies FrameUp);
      return;
    }

    const postBtn = target.closest<HTMLButtonElement>("[data-placement-input-post]");
    if (postBtn) {
      event.preventDefault();
      const postPath = postBtn.dataset.placementInputPost || "";
      const rawBody = postBtn.dataset.placementInputBody || "{}";
      if (!postPath) return;
      postBtn.disabled = true;
      void molisWorkRequest(route(postPath), {
        method: "POST",
        body: JSON.parse(rawBody),
        fallback: postBtn.dataset.placementInputFail || globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"),
      }).then(() => {
        const row = postBtn.closest("article"), done = postBtn.dataset.placementInputDone;
        if (done) {
          const st = row?.querySelector("[data-placement-input-state]");
          if (st) st.textContent = done;
          postBtn.parentElement?.remove();
        } else {
          row?.remove();
        }
      }, error => {
        postBtn.disabled = false;
        const toast = document.querySelector<HTMLElement>("[data-failure-toast]");
        const fallback = postBtn.dataset.placementInputFail || globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again");
        if (toast) molisWorkRequest.toast(toast, error, fallback);
        else {
          const line = postBtn.closest("article")?.querySelector("[data-placement-input-state]");
          if (line) molisWorkRequest.show(line, error, fallback);
        }
      });
      return;
    }

    const addBtn = target.closest<HTMLElement>("[data-placement-input-add]");
    if (addBtn && addBtn.dataset.placementTargetKind && addBtn.dataset.placementTargetId) {
      event.preventDefault();
      const credential = takeCredential?.();
      port.postMessage({ type: "placement-material-act", act: "add", targetKind: addBtn.dataset.placementTargetKind, targetId: addBtn.dataset.placementTargetId, ...(credential ? { credential } : {}) } satisfies FrameUp);
      return;
    }

    const createBtn = target.closest<HTMLButtonElement>("[data-placement-create]");
    if (createBtn && createBtn.dataset.placementCreate) {
      event.preventDefault();
      const credential = takeCredential?.();
      port.postMessage({
        type: "placement-material-act",
        act: "create",
        station: createBtn.dataset.placementCreate,
        title: (createBtn.textContent || "").trim() || createBtn.dataset.placementCreateTitle || "",
        targetKind: createBtn.dataset.placementTargetKind,
        targetId: createBtn.dataset.placementTargetId,
        ...(credential ? { credential } : {}),
      } satisfies FrameUp);
      return;
    }

    const actBtn = target.closest<HTMLElement>("[data-placement-frame-action]");
    if (actBtn) {
      const act = actBtn.dataset.placementFrameAction;
      const id = Number(actBtn.dataset.placementFrameRow || 0);
      if ((act === "open" || act === "remove" || act === "source-review") && id > 0) {
        event.preventDefault();
        const credential = takeCredential?.();
        port.postMessage({ type: "placement-material-act", act, id, ...(credential ? { credential } : {}) } satisfies FrameUp);
      }
    }
  });
}

function isOwnReviewAction(raw: string | undefined, pluginId: string): boolean {
  if (!raw) return false;
  try {
    const parsed = JSON.parse(raw) as { provider_id?: unknown };
    return parsed?.provider_id === pluginId;
  } catch {
    return false;
  }
}

/** Labels are produced by the existing placement painter under this page's authority, never copied from child HTML. */
export function pagePlacement(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement, pluginId: string, pageId: string, route: (path: string) => string, consumeGesture: FrameGestureCheck = fallbackGestureCheck) {
  const slots = new Map<number, { node: HTMLElement; html: string }>();
  const mirror = document.createElement("div");
  mirror.hidden = true;
  mirror.setAttribute("aria-hidden", "true");
  mirror.dataset.placementFrameMirror = "";
  root.append(mirror);
  const mirrorMaterials = new Map<number, { node: HTMLElement; last: string }>();
  const mirrorSnapshots = new Map<number, { node: HTMLElement; last: string }>();
  const painterOf = () => globalThis.molisPlacement ?? (window.top as typeof globalThis | null)?.molisPlacement;

  const extractActions = (node: HTMLElement): PlacementMaterialAction[] => {
    const container = node.querySelector(".placement-linked-material-actions");
    if (!container) return [];
    const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
    const out: PlacementMaterialAction[] = [];
    for (const button of buttons) {
      if (button.hasAttribute("data-placement-source-review")) {
        out.push({ name: "source-review", label: button.textContent || "" });
      } else if (button === buttons.at(-1) && !node.dataset.sourceReviewPending) {
        out.push({ name: "remove", label: button.textContent || "" });
      } else {
        out.push({ name: "open", label: button.textContent || "" });
      }
    }
    return out;
  };

  const publishMaterials = () => {
    for (const [id, entry] of [...mirrorMaterials]) {
      if (!entry.node.isConnected) {
        mirrorMaterials.delete(id);
        port.postMessage({ type: "placement-material-update", id, kind: "material", gone: false, filled: true, removed: true } satisfies FrameDown);
        continue;
      }
      const stateHtml = entry.node.querySelector("[data-placement-material-state]")?.innerHTML ?? "";
      const gone = entry.node.classList.contains("is-gone");
      const filled = entry.node.dataset.placementFilled === "1";
      const digest = entry.node.dataset.placementInputDigest;
      const pendingReview = entry.node.dataset.sourceReviewPending === "1";
      const actions = extractActions(entry.node);
      const next = JSON.stringify([stateHtml, gone, filled, digest, pendingReview, actions]);
      if (next !== entry.last) {
        entry.last = next;
        port.postMessage({ type: "placement-material-update", id, kind: "material", stateHtml, gone, filled, digest, pendingReview, actions } satisfies FrameDown);
      }
    }
    for (const [id, entry] of [...mirrorSnapshots]) {
      if (!entry.node.isConnected) {
        mirrorSnapshots.delete(id);
        port.postMessage({ type: "placement-material-update", id, kind: "snapshot", gone: false, filled: true, removed: true } satisfies FrameDown);
        continue;
      }
      const stateHtml = entry.node.querySelector("[data-placement-snapshot-state]")?.innerHTML ?? "";
      const gone = entry.node.classList.contains("is-gone");
      const filled = entry.node.dataset.placementFilled === "1";
      const next = JSON.stringify([stateHtml, gone, filled]);
      if (next !== entry.last) {
        entry.last = next;
        port.postMessage({ type: "placement-material-update", id, kind: "snapshot", stateHtml, gone, filled } satisfies FrameDown);
      }
    }
  };

  const publish = () => {
    // A trusted side document shares the workbench's painter; only the opaque child lacks access to it.
    if (!globalThis.molisPlacement) {
      const painter = painterOf();
      for (const entry of slots.values()) {
        if (entry.node.hasAttribute("data-placement-slot")) void painter?.paintBar(entry.node);
        else if (!entry.node.childElementCount) painter?.paintTargets(root);
      }
    }
    for (const [id, entry] of slots) if (entry.node.innerHTML !== entry.html) {
      entry.html = entry.node.innerHTML;
      port.postMessage({ type: "placement-label", id, html: entry.html } satisfies FrameDown);
    }
    publishMaterials();
  };
  scope.observe(new MutationObserver(publish), root, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["aria-label", "data-kind", "data-assistant-context", "data-placement-filled", "data-placement-input-digest", "data-source-review-pending", "class"] });
  scope.own(() => {
    for (const entry of slots.values()) entry.node.remove();
    slots.clear();
    mirrorMaterials.clear();
    mirrorSnapshots.clear();
    mirror.remove();
  });

  const gestureOk = (credential?: unknown) => scope.visible && document.activeElement === frame && consumeGesture(credential, { requireFocus: true });

  return (message: PlacementUp) => {
    if (message.type === "placement-open") {
      const named = message.part === "put" || message.part === "sent" ? `[data-placement-part="${message.part}"]` : ".placement-bar";
      if (gestureOk(message.credential)) slots.get(message.id)?.node.querySelector<HTMLButtonElement>(named)?.click();
      return;
    }
    if (message.type === "placement-materials-sync") {
      const keptMat = new Set<number>();
      for (const spec of Array.isArray(message.materials) ? message.materials : []) {
        if (!Number.isSafeInteger(spec.id) || spec.id <= 0) continue;
        keptMat.add(spec.id);
        if (!mirrorMaterials.has(spec.id)) {
          const node = document.createElement("article");
          node.dataset.placementMaterial = "";
          node.dataset.placementKind = String(spec.kind || "");
          node.dataset.placementId = String(spec.objectId || "");
          node.dataset.placementTargetKind = String(spec.targetKind || "");
          node.dataset.placementTargetId = String(spec.targetId || "");
          if (spec.bindingId !== undefined) node.dataset.placementInputBinding = String(spec.bindingId);
          if (spec.digest !== undefined) node.dataset.placementInputDigest = String(spec.digest);
          if (isOwnReviewAction(spec.reviewAction, pluginId)) {
            node.dataset.placementSourceReviewAction = spec.reviewAction!;
            if (spec.reviewDraft !== undefined) node.dataset.placementSourceReviewDraft = String(spec.reviewDraft);
          }
          const state = document.createElement("small"); state.dataset.placementMaterialState = "";
          const actions = document.createElement("span"); actions.className = "placement-linked-material-actions";
          node.append(state, actions);
          mirror.append(node);
          mirrorMaterials.set(spec.id, { node, last: "" });
        }
      }
      for (const [id, entry] of [...mirrorMaterials]) if (!keptMat.has(id)) { entry.node.remove(); mirrorMaterials.delete(id); }

      const keptSnap = new Set<number>();
      for (const spec of Array.isArray(message.snapshots) ? message.snapshots : []) {
        if (!Number.isSafeInteger(spec.id) || spec.id <= 0) continue;
        keptSnap.add(spec.id);
        if (!mirrorSnapshots.has(spec.id)) {
          const node = document.createElement("article");
          node.dataset.placementSnapshot = String(spec.snapshot || "");
          const state = document.createElement("small"); state.dataset.placementSnapshotState = "";
          node.append(state);
          mirror.append(node);
          mirrorSnapshots.set(spec.id, { node, last: "" });
        }
      }
      for (const [id, entry] of [...mirrorSnapshots]) if (!keptSnap.has(id)) { entry.node.remove(); mirrorSnapshots.delete(id); }
      painterOf()?.paintMaterials?.(mirror);
      publishMaterials();
      return;
    }
    if (message.type === "placement-material-act") {
      if (!gestureOk(message.credential)) return;
      void (async () => {
        try {
          await molisWorkRequest(route("/api/host/plugin-page-check"), { body: {}, scope, headers: { "x-molis-plugin-page": pageId } });
          scope.assertCurrent();
          const painter = painterOf();
          if (!painter) return;
          if (message.act === "add") {
            if (message.targetKind && message.targetId) await painter.addTargetInput?.(message.targetId, message.targetKind);
          } else if (message.act === "create") {
            const attachTo = message.targetKind && message.targetId ? { kind: message.targetKind, id: message.targetId } : null;
            const created = await painter.createAttached?.(message.station, message.title, attachTo);
            if (created && scope.alive) {
              port.postMessage({ type: "placement-material-created", ...created } satisfies FrameDown);
            }
          } else {
            const entry = mirrorMaterials.get(message.id);
            const container = entry?.node.querySelector(".placement-linked-material-actions");
            if (!entry || !container) return;
            const buttons = [...container.querySelectorAll<HTMLButtonElement>("button")];
            const target = message.act === "source-review"
              ? buttons.find(b => b.hasAttribute("data-placement-source-review"))
              : message.act === "remove"
                ? (!entry.node.dataset.sourceReviewPending ? buttons.at(-1) : undefined)
                : buttons.find(b => !b.hasAttribute("data-placement-source-review") && b !== buttons.at(-1));
            target?.click();
          }
        } catch { /* refused or disposed */ }
      })();
      return;
    }
    if (!Array.isArray(message.slots)) return;
    const kept = new Set<number>();
    for (const value of message.slots) {
      if (!value || !Number.isSafeInteger(value.id) || value.id <= 0 || kept.has(value.id)) continue;
      kept.add(value.id);
      let entry = slots.get(value.id);
      if (!entry) {
        const node = document.createElement("span"); node.toggleAttribute(value.target ? "data-placement-target" : "data-placement-slot", true);
        if (!value.saved) node.dataset.placementSaved = "off";
        // Measure the proxy here, but leave keyboard interaction to the button inside the frame.
        node.inert = true;
        node.setAttribute("aria-hidden", "true"); node.style.cssText = "position:absolute;opacity:0;pointer-events:none";
        root.append(node); entry = { node, html: "" }; slots.set(value.id, entry);
      }
      const box = value.box;
      if (box && [box.x, box.y, box.width, box.height].every(Number.isFinite)) {
        Object.assign(entry.node.style, { left: Math.max(0, Math.min(frame.clientWidth, box.x)) + "px", top: Math.max(0, Math.min(frame.clientHeight, box.y)) + "px",
          width: Math.max(0, Math.min(frame.clientWidth, box.width)) + "px", height: Math.max(0, Math.min(frame.clientHeight, box.height)) + "px" });
      }
    }
    for (const [id, entry] of slots) if (!kept.has(id)) { entry.node.remove(); slots.delete(id); }
  };
}
