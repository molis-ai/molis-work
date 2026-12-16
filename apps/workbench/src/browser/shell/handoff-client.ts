import type { MarketHost } from "./ports.js";

export function createHandoff(detail: HTMLElement | null | undefined, host: MarketHost) {
  let knownExecutors: ReturnType<typeof host.executors> | null = null;
  const paintHandoff = (fromLiveOffers = false) => {
    const row = detail?.querySelector<HTMLElement>("[data-artifact-handoff]");
    if (!row) return;
    const offers = knownExecutors ?? host.executors?.() ?? null;
    if (!Array.isArray(offers)) return;
    if (!fromLiveOffers) {
      // Fresh server-rendered detail HTML is authoritative for removals (e.g. UPS revoke);
      // only filter out server buttons that live status checks already found unusable.
      const unusable = new Set(offers.filter((item) => item && item.plugin_id && item.problem).map((item) => item.plugin_id));
      row.querySelectorAll<HTMLElement>("[data-artifact-executor]").forEach((button) => {
        if (unusable.has(button.dataset.artifactExecutor!)) button.remove();
      });
      return;
    }
    row.querySelectorAll<HTMLElement>("[data-artifact-executor]").forEach((button) => button.remove());
    for (const item of offers) {
      if (!item || !item.plugin_id || item.problem) continue;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "mw-btn";
      button.dataset.artifactHand = item.plugin_id;
      button.dataset.artifactExecutor = item.plugin_id;
      button.textContent = globalThis.t.text("workbench.browser-ui.hand-to-plugin", { plugin: item.title || item.plugin_id });
      row.append(button);
    }
  };
  const showHandoff = (offers?: ReturnType<typeof host.executors>) => {
    if (offers !== undefined) {
      knownExecutors = Array.isArray(offers) ? offers : null;
      if (!Array.isArray(offers)) return;
    }
    paintHandoff(offers !== undefined);
  };
  document.addEventListener("molis-work:plugins-changed", (event) => {
    const gone = (event as CustomEvent)?.detail?.gone || [],
      came = (event as CustomEvent)?.detail?.came || [];
    if (gone.length) {
      if (Array.isArray(knownExecutors)) knownExecutors = knownExecutors.filter((one) => !gone.includes(one.plugin_id));
      detail?.querySelectorAll<HTMLElement>("[data-artifact-executor]").forEach((button) => {
        if (gone.includes(button.dataset.artifactExecutor)) button.remove();
      });
    }
    if (came.length) knownExecutors = null;
  });
  document.addEventListener("click", (event) => {
    const button = (event.target as HTMLElement).closest?.<HTMLButtonElement>("[data-artifact-hand]")!;
    const row = button?.closest<HTMLElement>("[data-artifact-handoff]");
    if (!row || button.hidden || button.disabled) return;
    const title = row.dataset.artifactTitle || "",
      version = Number(row.dataset.artifactVersion);
    const shown = row
      .closest<HTMLElement>("[data-artifact-detail]")
      ?.querySelector<HTMLElement>("[data-artifact-business-preview], .artifact-document-preview");
    // The preview as shown; the Assistant keeps the beginning of a longer one and its title says so (one cut for every page message).
    const text = ((shown && shown.innerText) || title).trim();
    const executor = button.dataset.artifactExecutor || "";
    if (executor) {
      const offers = knownExecutors ?? host.executors?.() ?? null;
      if (Array.isArray(offers) && !offers.some((one) => one && one.plugin_id === executor && !one.problem)) {
        paintHandoff(true);
        return;
      }
    }
    window.dispatchEvent(
      new CustomEvent("molis:assistant-message", {
        detail: {
          message_id: crypto.randomUUID(),
          purpose: "delegate",
          source: { surface: "artifacts", title: globalThis.t.text("workbench.handoff-client.result") },
          object: { kind: "artifact", id: row.dataset.artifactSubject, title, version },
          materials: [{ title: globalThis.t.text("workbench.handoff-client.result-title-version-version", { title, version }), text }],
          ...(executor ? { executor } : {}),
        },
      }),
    );
  });

  return showHandoff;
}
