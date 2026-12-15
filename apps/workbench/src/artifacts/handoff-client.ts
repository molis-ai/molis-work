/**
 * 「交给助理 / 执行插件」 in a 成果 version's detail (specs/artifact-positioning 五.1, PEQ-09): the person's click hands the
 * version to the Assistant or to any discovered work-executor plugin as material of a new work — its subject, so the work is
 * listed under 「被谁引用」, and the text the detail shows. Runs inside the workbench's 成果 client and shares its `readText` and `detail`.
 */
export const ARTIFACT_HANDOFF_CLIENT_SCRIPT = String.raw`
  let knownExecutors = null;
  const paintHandoff = (fromLiveOffers = false) => {
    const row = detail?.querySelector("[data-artifact-handoff]");
    if (!row) return;
    const offers = knownExecutors ?? host.executors?.() ?? null;
    if (!Array.isArray(offers)) return;
    if (!fromLiveOffers) {
      // Fresh server-rendered detail HTML is authoritative for removals (e.g. UPS revoke);
      // only filter out server buttons that live status checks already found unusable.
      const unusable = new Set(offers.filter((item) => item && item.plugin_id && item.problem).map((item) => item.plugin_id));
      row.querySelectorAll("[data-artifact-executor]").forEach((button) => {
        if (unusable.has(button.dataset.artifactExecutor)) button.remove();
      });
      return;
    }
    row.querySelectorAll("[data-artifact-executor]").forEach((button) => button.remove());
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
  const showHandoff = (offers) => {
    if (offers !== undefined) {
      knownExecutors = Array.isArray(offers) ? offers : null;
      if (!Array.isArray(offers)) return;
    }
    paintHandoff(offers !== undefined);
  };
  document.addEventListener("molis-work:plugins-changed", (event) => {
    const gone = event?.detail?.gone || [], came = event?.detail?.came || [];
    if (gone.length) {
      if (Array.isArray(knownExecutors)) knownExecutors = knownExecutors.filter((one) => !gone.includes(one.plugin_id));
      detail?.querySelectorAll("[data-artifact-executor]").forEach((button) => {
        if (gone.includes(button.dataset.artifactExecutor)) button.remove();
      });
    }
    if (came.length) knownExecutors = null;
  });
  document.addEventListener("click", (event) => {
    const button = event.target.closest?.("[data-artifact-hand]");
    const row = button?.closest("[data-artifact-handoff]");
    if (!row || button.hidden || button.disabled) return;
    const title = row.dataset.artifactTitle || "", version = Number(row.dataset.artifactVersion);
    const shown = row.closest("[data-artifact-detail]")?.querySelector("[data-artifact-business-preview], .artifact-document-preview");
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
    window.dispatchEvent(new CustomEvent("molis:assistant-message", { detail: {
      message_id: crypto.randomUUID(), purpose: "delegate", source: { surface: "artifacts", title: globalThis.t.text("workbench.handoff-client.result") },
      object: { kind: "artifact", id: row.dataset.artifactSubject, title, version },
      materials: [{ title: globalThis.t.text("workbench.handoff-client.result-title-version-version", { title, version }), text }],
      ...(executor ? { executor } : {}),
    } }));
  });
`;
