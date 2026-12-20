import { isAbort } from "@molis-ai/molis-work-plugin-sdk/browser";
import { createPageWork } from "@molis-ai/molis-work-plugin-sdk/page-work";
import { required, remembered } from "./dom.js";
import { imagesRequest } from "./request.js";
import type { Draft, Elements, ImagesHost, ImagesPage, ImagesState, Scope } from "./types.js";

const uiText = globalThis.t;

const elementsOf = (root: HTMLElement): Elements => {
  const field = <T extends HTMLElement>(name: string) => required<T>(root, `[data-images-${name}]`);
  return {
    compose: field("compose"), prompt: field("prompt"), size: field("size"), ratio: field("ratio"), generate: field("generate"),
    result: field("result"), dialog: field("dialog"), connectionForm: field("connection-form"), connectionName: field("connection-name"),
    connectionUrl: field("connection-url"), connectionModel: field("connection-model"),
    serviceMenu: field("service-menu"),
  };
};

const freshState = (context: string): ImagesState => ({
  context, conns: [], services: "", ownSize: false, jobs: [], historyRead: Promise.resolve(), selectedJob: null,
  cid: "", jobId: "", editingId: "", editingFormat: "openai-images",
  pending: null, resumeConnection: null, submitting: false, saving: false, cancelling: false, listSeq: 0, loadSeq: 0,
  resultSignature: "",
});

/** The browser owns drafts only; jobs and credentials belong to the local host. */
export function createPage(host: ImagesHost, life: Scope, root: HTMLElement): ImagesPage {
  const readText = uiText.text;
  const el = elementsOf(root);
  const field = <T extends HTMLElement = HTMLElement>(name: string): T => required<T>(root, `[data-images-${name}]`);
  const projectId = () => String(host.projectId() || "");
  const s = freshState(projectId());
  const statuses = {
    saved: uiText.text("images.status.saved"), running: uiText.text("images.status.running"), succeeded: uiText.text("images.status.succeeded"), failed: uiText.text("images.status.failed"),
    cancelled: uiText.text("images.status.cancelled"), interrupted: uiText.text("images.status.interrupted"),
  };
  const page: ImagesPage = {
    host, readText, life, root, el, s, statuses, field, projectId,
    request: imagesRequest(host, life), work: createPageWork(root),
    say(message, isError = false, selector = "[data-images-note]") {
      if (!life.alive) return;
      const node = required<HTMLElement>(root, selector);
      node.textContent = message || "";
      node.hidden = !message;
      node.classList.toggle("is-error", Boolean(message && isError));
    },
    showFailure(error, fallback = uiText.text("images.error.request"), selector = "[data-images-note]", steps) {
      if (!life.alive || isAbort(error)) return;
      const node = required<HTMLElement>(root, selector);
      node.hidden = false;
      node.classList.add("is-error");
      molisWorkRequest.show(node, error, fallback, steps);
    },
    pickedConn: () => s.conns.find((item) => item.id === s.cid),
    saveDraft() {
      remembered(() => sessionStorage.setItem(`molis-work-images-draft:${s.context}`, JSON.stringify({
        prompt: el.prompt.value, size: el.size.value, aspect_ratio: el.ratio.value, connection_id: s.cid, selected_id: s.jobId, pending: s.pending,
      })));
    },
    restoreDraft() {
      let draft: Draft = {};
      try { draft = (JSON.parse(sessionStorage.getItem(`molis-work-images-draft:${s.context}`) || "{}") as Draft | null) || {}; } catch { draft = {}; }
      const word = (value: unknown) => (typeof value === "string" ? value : "");
      el.prompt.value = word(draft.prompt);
      el.size.value = word(draft.size);
      el.ratio.value = word(draft.aspect_ratio);
      s.cid = word(draft.connection_id);
      s.jobId = word(draft.selected_id);
      const pending = draft.pending;
      s.pending = pending && typeof pending.request_id === "string" && typeof pending.fingerprint === "string"
        ? { request_id: pending.request_id, fingerprint: pending.fingerprint } : null;
    },
    expand() {
      root.dataset.expanded = "true";
      field("workspace").hidden = false;
    },
    /** The generation record on screen, for the placement bar and the Assistant. */
    publishContext(job) {
      const value: Record<string, unknown> = { plugin_id: host.pluginId, surface_title: uiText.text("images.page.title") };
      if (job) value.object = { kind: job.status === "saved" && job.images.length ? "generated_image" : "image_job", id: job.id, version: `${job.status}:${(job.images || []).length}`, title: job.prompt };
      root.setAttribute("data-assistant-context", JSON.stringify(value));
    },
    syncGenerate() {
      if (!life.alive) return;
      const connection = page.pickedConn();
      // A service without a usable key can still be pressed: the key is asked for in place, on the platform's card (ASC-70).
      el.generate.disabled = s.submitting || !s.context || !connection || !el.prompt.value.trim();
      el.generate.textContent = s.submitting ? uiText.text("images.compose.submitting") : uiText.text("images.compose.generate");
      field("project-note").hidden = Boolean(s.context);
    },
  };
  return page;
}
