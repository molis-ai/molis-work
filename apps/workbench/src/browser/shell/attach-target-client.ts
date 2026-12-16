import type { PlacementAttachKindView, PlacementTargetPage } from "@molis-ai/molis-work-contracts/services/placement";
import type { Route } from "./ports.js";

export function bindAttachTarget(route: Route, refreshArtifactAfterWrite: (source: HTMLElement) => () => void) {
  // Targets declaring a placement_relation are read when the person opens the control, not with every detail.
  const targetReads = new WeakMap<HTMLDetailsElement, AbortController>();
  document.addEventListener(
    "toggle",
    async (event) => {
      const box = event.target;
      if (!(box instanceof HTMLDetailsElement) || !box.matches("[data-artifact-attach-target]")) return;
      targetReads.get(box)?.abort();
      if (!box.open) return;
      const lifetime = new AbortController();
      targetReads.set(box, lifetime);
      const form = box.querySelector<HTMLFormElement>("[data-artifact-attach-target-form]")!,
        select = box.querySelector("select")!,
        status = box.querySelector<HTMLElement>("[data-artifact-attach-target-status]")!;
      const projectId = document.body.dataset.projectId || "";
      const ref = JSON.parse(form.dataset.artifactReference!);
      const object = { kind: "artifact", id: ref.version_uuid, project_id: projectId };
      const pending: PlacementTargetPage[] = [];
      box.querySelector<HTMLElement>("[data-attach-more]")?.remove();
      const more = document.createElement("button");
      more.type = "button";
      more.className = "mw-btn mw-btn--ghost mw-btn--sm";
      more.dataset.attachMore = "";
      more.textContent = globalThis.t.text("workbench.placement.load-more");
      more.hidden = true;
      select.after(more);
      select.replaceChildren();
      let several = false;
      const load = async (page: (typeof pending)[number]) => {
        more.disabled = true;
        try {
          const payload = await molisWorkRequest<{ kinds: PlacementAttachKindView[] }>(route("/api/placement/attach-targets"), {
            body: { project_id: projectId, object, ...page },
            signal: lifetime.signal,
            fallback: globalThis.t.text("workbench.attach-target-client.could-not-load-targets"),
          });
          if (lifetime.signal.aborted) return;
          several ||= payload.kinds.length > 1;
          for (const kind of payload.kinds) {
            for (const target of kind.targets)
              select.add(
                new Option(several ? kind.noun + " · " + target.title : target.title, JSON.stringify({ kind: kind.kind, id: target.id })),
              );
            if (kind.next_cursor != null) pending.push({ target_kind: kind.kind, cursor: kind.next_cursor });
          }
          status.textContent =
            select.options.length || pending.length ? "" : globalThis.t.text("workbench.attach-target-client.nothing-to-attach-yet");
        } catch (error) {
          if (lifetime.signal.aborted) return;
          pending.unshift(page);
          molisWorkRequest.show(status, error, globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"));
        } finally {
          more.hidden = !pending.length;
          more.disabled = false;
        }
      };
      more.onclick = () => load(pending.shift()!);
      await load({});
    },
    true,
  );
  document.addEventListener("submit", async (event) => {
    const form = (event.target as HTMLElement).closest?.<HTMLFormElement>("[data-artifact-attach-target-form]");
    if (!form) return;
    event.preventDefault();
    const chosen = (form.elements as HTMLFormControlsCollection & { target: HTMLSelectElement }).target.value,
      button = form.querySelector<HTMLButtonElement>("button[type=submit]")!,
      status = form.querySelector<HTMLElement>("[data-artifact-attach-target-status]")!;
    if (!chosen || button.disabled) return;
    const refresh = refreshArtifactAfterWrite(form);
    button.disabled = true;
    status.textContent = "";
    try {
      const projectId = document.body.dataset.projectId || "";
      const ref = JSON.parse(form.dataset.artifactReference!);
      const target = JSON.parse(chosen);
      const object = { kind: "artifact", id: ref.version_uuid, project_id: projectId };
      await molisWorkRequest(route("/api/placement/attach"), {
        body: { project_id: projectId, object, target, mode: "fixed" },
        fallback: globalThis.t.text("workbench.attach-target-client.input-was-not-recorded"),
      });
      // The detail reloads so 「被谁引用」 shows the target.
      refresh();
    } catch (error) {
      molisWorkRequest.show(status, error, globalThis.t.text("common.request-client.can-t-do-that-right-now-try-again"));
    } finally {
      button.disabled = false;
    }
  });
}
