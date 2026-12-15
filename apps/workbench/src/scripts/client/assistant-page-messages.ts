import { ASSISTANT_THREAD_REPLY_SCRIPT } from "./assistant-step-row.js";

/** What plugin pages tell the Assistant (spec 8.3): opening, messages, delegation and filling the input, with the thread-reply fragment joined in. A part of ASSISTANT_ISLAND_FACTORY_SCRIPT, joined in place. */
export const ASSISTANT_PAGE_MESSAGES_PART = String.raw`  /* ─── What plugin pages tell the Assistant (spec 8.3): by purpose, never by wording ───────────────────────── */
  const heard = new Set();
  const webAddress = (value) => { try { return typeof value === "string" && ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; } };
  const tidyMessage = (raw) => {
    if (!raw || typeof raw !== "object" || typeof raw.message_id !== "string" || !raw.message_id) return null;
    if (!["background", "change", "suggest", "delegate", "reply"].includes(raw.purpose)) return null;
    if (!raw.source || typeof raw.source.surface !== "string" || !raw.source.surface) return null;
    const source = { surface: raw.source.surface, title: typeof raw.source.title === "string" && raw.source.title ? raw.source.title : raw.source.surface, ...(typeof raw.source.plugin_id === "string" && raw.source.plugin_id ? { plugin_id: raw.source.plugin_id } : {}) };
    const object = raw.object && typeof raw.object.kind === "string" && typeof raw.object.id === "string" && raw.object.kind && raw.object.id
      ? Object.assign({ kind: raw.object.kind, id: raw.object.id }, typeof raw.object.title === "string" ? { title: raw.object.title } : {},
        typeof raw.object.version === "number" || typeof raw.object.version === "string" ? { version: raw.object.version } : {}) : null;
    const mats = Array.isArray(raw.materials) ? raw.materials.filter((item) => item && typeof item.title === "string" && typeof item.text === "string" && item.text)
      .map((item) => ({ title: item.title, text: item.text, ...(webAddress(item.url) ? { url: item.url } : {}) })) : [];
    return { message_id: raw.message_id, purpose: raw.purpose, source, object, text: typeof raw.text === "string" ? raw.text.trim() : "", materials:mats,
      work_id: typeof raw.work_id === "string" && raw.work_id ? raw.work_id : null, executor: typeof raw.executor === "string" && raw.executor ? raw.executor : null, thread: tidyThread(raw.thread) };
  };
  const delegatedMaterials = new WeakSet();
  const bring = (message) => {
    const items = message.materials.length || !message.object ? message.materials : [{ kind: "object", title: message.object.title || message.object.id }];
    items.forEach((item, index) => {
      let material = files.find(file => file.title === item.title && file.text === item.text && file.url === item.url
        && file.object?.kind === message.object?.kind && file.object?.id === message.object?.id && file.object?.version === message.object?.version
        && file.source?.surface === message.source.surface && file.source?.plugin_id === message.source.plugin_id);
      if (!material) {
        material = { material_id: "msg-" + message.message_id + "-" + index, kind: item.kind || "text", title: item.title, text: item.text,
          explicit: true, source: message.source, ...(message.object ? { object: message.object } : {}), ...(item.url ? { url: item.url } : {}) };
        files.push(material);
      }
      if (message.purpose === "delegate" && message.object) delegatedMaterials.add(material);
    });
    paintMats();
  };
  const showOffer = (message, unconfirmed) => stepRow?.offer(message, unconfirmed); ${ASSISTANT_THREAD_REPLY_SCRIPT}
  // Assistant requests accept 8–80 [A-Za-z0-9-] key characters. Hash any key outside that shape into a separate namespace.
  const pageRequestKey = async (id) => {
    const key = "msg-" + id;
    if (/^[A-Za-z0-9-]{8,80}$/.test(key)) return key;
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(JSON.stringify(id)));
    return "msgv1-" + Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
  };
  const delegate = async (message) => {
    const revision = materialRevision;
    if (sending) { showOffer(message, false); return; }
    if (message.work_id && works.some((work) => work.work_id === message.work_id)) await switchTo(message.work_id);
    else await aboutObject(message.work_id ? null : message.object);
    if (materialRevision !== revision) return;
    const named = message.text ? await pageRequestKey(message.message_id) : undefined;
    const wantExecutor = Boolean(!message.work_id && message.executor);
    if (wantExecutor) {
      const currentWork = getWork();
      const sameCarrier = currentWork?.executor?.kind === "plugin"
        && currentWork.executor.plugin_id === message.executor
        && (!project || currentWork.scope?.project_id === project.id);
      if (currentWork && !sameCarrier) {
        await startNew();
        if (materialRevision !== revision) return;
      }
      if (project && nextScope !== "project") nextScope = "project";
    }
    await ensureExecutors(wantExecutor);
    if (materialRevision !== revision) return;
    if (wantExecutor) {
      if (!executorOffer(message.executor)) {
        const rejected = executors.find((one) => one.plugin_id === message.executor);
        const reason = rejected?.problem || readText("workbench.assistant-executor.executor-cannot-be-used-right-now");
        host.showToast?.(reason, true);
        return;
      }
      nextExec = message.executor; nextMode = ""; paintAim(); paintSum();
    } else if (!message.work_id && message.source?.surface === "artifacts" && nextExec !== "assistant") {
      nextExec = "assistant"; nextMode = ""; paintAim(); paintSum();
    }
    bring(message);
    if (!message.text) { setPanel(true); input.focus(); return; }
    // The same message twice starts one work: it keeps its own key.
    void say(message.text, { named, written_by: "page" });
  };
  document.addEventListener("molis:assistant-open", async (event) => {
    const detail = event.detail && typeof event.detail === "object" ? event.detail : {};
    const revision = materialRevision;
    const named = typeof detail.work_id === "string" && detail.work_id ? detail.work_id : "";
    if (named && !works.some((work) => work.work_id === named)) await loadWorks(true);
    if (materialRevision !== revision) return;
    // The work on show reads itself again, so a card just placed in it shows now.
    if (named && works.some((work) => work.work_id === named)) await (named === curId ? reload().then(poll) : switchTo(named));
    else if (detail.new === true || named) await startNew();
    if (materialRevision !== revision) return;
    const source = detail.source && typeof detail.source.surface === "string" && detail.source.surface
      ? { surface: detail.source.surface, title: typeof detail.source.title === "string" && detail.source.title ? detail.source.title : detail.source.surface, ...(typeof detail.source.plugin_id === "string" && detail.source.plugin_id ? { plugin_id: detail.source.plugin_id } : {}) } : null;
    // What was in hand goes in the strip with the object it came from, so the work is linked under it; no words are
    // written for the person (spec §21.2 point 4). It stands for the page's selection, which is not carried twice.
    const object = tidyMessage({ message_id: "open", purpose: "delegate", source: { surface: "page" }, object: detail.object })?.object;
    // A reference the platform's materials service gave (the side panel's quote, snapshot or file as it is) goes in as it is; the Host reads it when the message is sent.
    const sameRef = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);
    const brought = Array.isArray(detail.materials) ? detail.materials.filter((item) => item && typeof item.title === "string" && (typeof item.text === "string" && item.text
      || item.ref && typeof item.ref === "object" && item.ref.subject && item.ref.pin && !files.some((file) => sameRef(file.reference?.material, item.ref))
      || item.subject && !files.some((file) => file.reference?.subject?.kind === item.subject.kind && file.reference.subject.id === item.subject.id))) : [];
    brought.forEach((item, index) => files.push(item.ref ? { material_id: "mat-" + crypto.randomUUID(), kind: "object", title: item.title, explicit: true, reference: { material: item.ref }, object: { kind: item.ref.subject.kind, id: item.ref.subject.id, title: item.title }, ...(source ? { source } : {}) } : item.subject ? { material_id: "kn-" + crypto.randomUUID(), kind: "object", title: item.title, explicit: true, reference: { subject: { kind: item.subject.kind, id: item.subject.id } }, object: { kind: item.subject.kind, id: item.subject.id, title: item.title }, ...(source ? { source } : {}) } : Object.assign({ material_id: "open-" + Date.now().toString(36) + "-" + index, kind: "text",
      title: item.title, text: item.text, explicit: true }, source ? { source } : {}, object ? { object } : {})));
    if (brought.length) sel = null;
    paintMats();
    if (detail.open !== false) setPanel(true);
    if (!detailsPane || detailsPane.hidden || !detailsPane.contains(document.activeElement)) input.focus();
  });
  window.addEventListener("molis:assistant-message", (event) => {
    const message = tidyMessage(event.detail);
    if (!message || heard.has(message.message_id)) return;
    heard.add(message.message_id);
    if (message.purpose === "background") {
      background = message; paintMats(); return;
    }
    if (message.purpose === "change") {
      if (!message.object) return;
      forgetRelated(message.object);
      if (view && belongsToWork(message.object)) void reload().then(poll).catch(() => {});
      return;
    }
    if (message.purpose === "suggest") { showOffer(message, false); return; }
    if (message.purpose === "delegate") {
      const asked = Boolean(navigator.userActivation && navigator.userActivation.isActive);
      if (asked) void delegate(message); else showOffer(message, true);
      return;
    }
    if (message.purpose === "reply") {
      if (!message.work_id || !message.object) return;
      void api("/works/" + encodeURIComponent(message.work_id) + "/results", "POST", { object: message.object, source: message.source })
        .then((res) => { if (curId === message.work_id) { view = res; render(); } })
        .catch((error) => showError(error));
    }
  });`;
