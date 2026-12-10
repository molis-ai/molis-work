import { CONVERSATION_ATTACHMENT_LIMITS } from "@molis-ai/molis-work-contracts/services/materials";
import { cutHead } from "@molis-ai/molis-work-plugin-sdk/whole-units";
import { ASSISTANT_THREAD_REPLY_SCRIPT } from "./assistant-step-row.js";
import { BROUGHT_TEXT_SCRIPT } from "./brought-text.js";

/** What plugin pages tell the Assistant (spec 8.3): opening, messages, delegation and filling the input, with the thread-reply fragment joined in. A part of ASSISTANT_ISLAND_FACTORY_SCRIPT, joined in place. */
export const ASSISTANT_PAGE_MESSAGES_PART = String.raw`  /* ─── What plugin pages tell the Assistant (spec 8.3): by purpose, never by wording ───────────────────────── */
  const heard = new Set();
  // A page's text cut to at most n UTF-16 units (the Host counts units too) without ending on half of a two-unit character: the SDK's one cut, sent as page script.
  const whole = ${cutHead};
  // A page's texts keep the rule for every material: past one material's text (the contract's material_text_chars) a text brings
  // its beginning and its title says so. How many is not cut here: the Send says it when one round would carry too many.
  const oneText = ${CONVERSATION_ATTACHMENT_LIMITS.material_text_chars}, bringText = ${BROUGHT_TEXT_SCRIPT};
  // Where a web page came from, as the page gave it in the material's own field: only an http(s) address is kept.
  const webAddress = (value) => { try { return typeof value === "string" && ["http:", "https:"].includes(new URL(value).protocol); } catch { return false; } };
  const tidyMessage = (raw) => {
    if (!raw || typeof raw !== "object" || typeof raw.message_id !== "string" || !raw.message_id || raw.message_id.length > 120) return null;
    if (!["background", "change", "suggest", "delegate", "reply"].includes(raw.purpose)) return null;
    if (!raw.source || typeof raw.source.surface !== "string" || !raw.source.surface) return null;
    const source = { surface: raw.source.surface.slice(0, 80), title: typeof raw.source.title === "string" && raw.source.title ? whole(raw.source.title, 80) : raw.source.surface.slice(0, 80), ...(typeof raw.source.plugin_id === "string" && raw.source.plugin_id ? { plugin_id: raw.source.plugin_id.slice(0, 200) } : {}) };
    const object = raw.object && typeof raw.object.kind === "string" && typeof raw.object.id === "string" && raw.object.kind && raw.object.id
      ? Object.assign({ kind: raw.object.kind.slice(0, 80), id: raw.object.id.slice(0, 200) }, typeof raw.object.title === "string" ? { title: whole(raw.object.title, 200) } : {},
        typeof raw.object.version === "number" || typeof raw.object.version === "string" ? { version: raw.object.version } : {}) : null;
    const mats = Array.isArray(raw.materials) ? raw.materials.filter((item) => item && typeof item.title === "string" && typeof item.text === "string" && item.text)
      .map((item) => Object.assign(bringText(whole(item.title, 200), item.text, oneText), webAddress(item.url) ? { url: item.url } : {})) : [];
    return { message_id: raw.message_id, purpose: raw.purpose, source, object, text: typeof raw.text === "string" ? raw.text.trim() : "", materials:mats,
      work_id: typeof raw.work_id === "string" && raw.work_id ? raw.work_id : null, executor: typeof raw.executor === "string" && raw.executor ? raw.executor.slice(0, 200) : null, thread: tidyThread(raw.thread) };
  };
  const delegatedMaterials = new WeakSet();
  const bring = (message) => {
    const items = message.materials.length || !message.object ? message.materials : [{ kind: "object", title: message.object.title || message.object.id }];
    items.forEach((item, index) => {
      let material = files.find(file => file.title === item.title && file.text === item.text
        && file.object?.kind === message.object?.kind && file.object?.id === message.object?.id && file.object?.version === message.object?.version
        && file.source?.surface === message.source.surface && file.source?.plugin_id === message.source.plugin_id);
      if (!material) {
        material = { material_id: "msg-" + message.message_id.slice(0, 40) + "-" + index, kind: item.kind || "text", title: item.title, text: item.text,
          explicit: true, source: message.source, ...(message.object ? { object: message.object } : {}), ...(item.url ? { url: item.url } : {}) };
        files.push(material);
      }
      if (message.purpose === "delegate" && message.object) delegatedMaterials.add(material);
    });
    paintMats();
  };
  const showOffer = (message, unconfirmed) => stepRow?.offer(message, unconfirmed); ${ASSISTANT_THREAD_REPLY_SCRIPT}
  const delegate = async (message) => {
    if (sending) { showOffer(message, false); return; }
    if (message.work_id && works.some((work) => work.work_id === message.work_id)) await switchTo(message.work_id);
    else await aboutObject(message.work_id ? null : message.object);
    await ensureExecutors();
    if (!message.work_id && message.executor && executorOffer(message.executor)) { nextExec = message.executor; nextMode = ""; paintAim(); paintSum(); } // e.g. the 成果库's 「交给 Coding」
    bring(message);
    if (!message.text) { setPanel(true); input.focus(); return; }
    // The same message twice starts one work: it keeps its own key.
    void say(message.text, { named: "msg-" + message.message_id, written_by: "page" });
  };
  document.addEventListener("molis:assistant-open", async (event) => {
    const detail = event.detail && typeof event.detail === "object" ? event.detail : {};
    const named = typeof detail.work_id === "string" && detail.work_id ? detail.work_id : "";
    if (named && !works.some((work) => work.work_id === named)) await loadWorks(true);
    // The work on show reads itself again, so a card just placed in it shows now.
    if (named && works.some((work) => work.work_id === named)) await (named === curId ? reload().then(poll) : switchTo(named));
    else if (detail.new === true || named) await startNew();
    const source = detail.source && typeof detail.source.surface === "string" && detail.source.surface
      ? { surface: detail.source.surface.slice(0, 80), title: typeof detail.source.title === "string" && detail.source.title ? whole(detail.source.title, 80) : detail.source.surface.slice(0, 80) } : null;
    // What was in hand goes in the strip with the object it came from, so the work is linked under it; no words are
    // written for the person (spec §21.2 point 4). It stands for the page's selection, which is not carried twice.
    const object = tidyMessage({ message_id: "open", purpose: "delegate", source: { surface: "page" }, object: detail.object })?.object;
    // A reference the platform's materials service gave (the side panel's quote, snapshot or file as it is) goes in as it is; the Host reads it when the message is sent.
    const sameRef = (a, b) => a && b && JSON.stringify(a) === JSON.stringify(b);
    const brought = Array.isArray(detail.materials) ? detail.materials.filter((item) => item && typeof item.title === "string" && (typeof item.text === "string" && item.text
      || item.ref && typeof item.ref === "object" && item.ref.subject && item.ref.pin && !files.some((file) => sameRef(file.reference?.material, item.ref))
      || item.subject && !files.some((file) => file.reference?.subject?.kind === item.subject.kind && file.reference.subject.id === item.subject.id))) : [];
    brought.forEach((item, index) => files.push(item.ref ? { material_id: "mat-" + crypto.randomUUID(), kind: "object", title: whole(item.title, 200), explicit: true, reference: { material: item.ref }, object: { kind: item.ref.subject.kind, id: item.ref.subject.id, title: whole(item.title, 200) }, ...(source ? { source } : {}) } : item.subject ? { material_id: "kn-" + crypto.randomUUID(), kind: "object", title: whole(item.title, 200), explicit: true, reference: { subject: { kind: item.subject.kind, id: item.subject.id } }, object: { kind: item.subject.kind, id: item.subject.id, title: whole(item.title, 200) }, ...(source ? { source } : {}) } : Object.assign({ material_id: "open-" + Date.now().toString(36) + "-" + index, kind: "text",
      ...bringText(whole(item.title, 200), item.text, oneText), explicit: true }, source ? { source } : {}, object ? { object } : {})));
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
