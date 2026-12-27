import type { UiPageReviewQuery, UiProjectReviewPort, UiProjectReviewResponse } from "@molis-ai/molis-work-contracts/platform/ui";
import type { AgentDelegationMode, AgentExactDelegationScope } from "@molis-ai/molis-work-contracts/services/agent-host";
import { INTERACTION_CREDENTIAL_TTL_MS } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { agentReviews, type ShowReviews } from "../agent-review/entry.js";
import { exactParameterView } from "../settings/exact-parameters.js";
import { pageDialogs } from "./dialogs.js";
import { fallbackGestureCheck, type FrameGestureCheck, type TakeInteractionCredential } from "./interaction-credential.js";
import { watchDecisions } from "./framed-area.js";
import { frameLayout, overFrame } from "./over-frame.js";
import { checkPageGrant, createPortRpc, isSafePositiveId, plainRecord, validBox } from "./port-rpc.js";
import type { FrameBox, FrameDown, FrameHost, FrameScope, FrameUp } from "./types.js";

/* ─── Review permission dialog ─── */

const MODE_WORD = {
  "read-only": "workbench.authorization.read-only",
  confirm: "workbench.authorization.confirm",
  automatic: "workbench.authorization.automatic",
} as const;
const MODE_NOTE = {
  "read-only": "workbench.authorization.read-only-note",
  confirm: "workbench.authorization.confirm-note",
  automatic: "workbench.authorization.automatic-note",
} as const;

type PermissionPreview = { title: string; scope: AgentExactDelegationScope; automatic: boolean; scope_version: string;
  storage_version: number; selection: { mode: AgentDelegationMode; revoked_at: string | null } | null };

/** The outer shell holds this dialog. The framed plugin never receives its data or controls. */
export async function openReviewPermission(trigger: HTMLElement, id: string, version: string, scope: FrameScope,
  route: (path: string) => string, headers: () => Record<string, string>): Promise<boolean> {
  const dialog = document.querySelector<HTMLDialogElement>("[data-review-permission-dialog]");
  if (!dialog || dialog.open) return false;
  const form = dialog.querySelector("form")!, save = form.querySelector<HTMLButtonElement>("[data-permission-save]")!;
  const status = form.querySelector<HTMLElement>("[data-permission-status]")!, error = form.querySelector<HTMLElement>("[data-permission-error]")!;
  const set = (key: string, value: string) => { form.querySelector<HTMLElement>("[data-permission-" + key + "]")!.textContent = value; };
  const endpoint = route("/api/agent/reviews/permission"), controller = new AbortController();
  const close = () => dialog.close();
  let finish!: (value: boolean) => void;
  const result = new Promise<boolean>(resolve => { finish = resolve; });
  let changed = false, generation = 0, preview: PermissionPreview | undefined;
  const field = (name: string) => String(new FormData(form).get(name));
  const mode = () => field("mode"), lifetime = () => field("lifetime");
  const automatic = form.querySelector<HTMLInputElement>("[name=mode][value=automatic]")!;
  const confirm = form.querySelector<HTMLInputElement>("[name=mode][value=confirm]")!;
  const render = () => {
    if (!preview) return;
    const selection = preview.selection;
    automatic.disabled = !preview.automatic;
    if (automatic.disabled && automatic.checked) confirm.checked = true;
    set("work", preview.title);
    set("mode-note", uiText.text(MODE_NOTE[mode() as keyof typeof MODE_NOTE]));
    set("lifetime-note", uiText.text(lifetime() === "work" ? "workbench.authorization.session-end" : "workbench.authorization.ongoing-end"));
    const detail = form.querySelector<HTMLElement>("[data-permission-scope]")!;
    detail.replaceChildren();
    if (mode() === "automatic") {
      const target = preview.scope.kind === "command-exact" ? preview.scope.workspace_path : "";
      if (target) detail.append(target);
      detail.append(exactParameterView(tag => document.createElement(tag), preview.scope.input_json, uiText.text("workbench.authorization.exact-parameters")));
    } else detail.append(uiText.text(mode() === "confirm" ? "workbench.authorization.confirm-scope" : "workbench.authorization.read-only-scope"));
    if (selection && !selection.revoked_at) {
      const note = document.createElement("p");
      note.textContent = uiText.text("workbench.authorization.replace", { mode: uiText.text(MODE_WORD[selection.mode]) });
      detail.append(note);
    }
    status.textContent = uiText.text("workbench.authorization.session-next-round");
  };
  const problem = (failure: unknown) => {
    if (!controller.signal.aborted) { status.textContent = ""; error.hidden = false; molisWorkRequest.show(error, failure); }
  };
  const load = async () => {
    const mine = ++generation;
    save.disabled = true; error.hidden = true; status.textContent = uiText.text("workbench.authorization.loading");
    try {
      const params = new URLSearchParams({ review_id: id, version, lifetime: lifetime() });
      const value = await molisWorkRequest<PermissionPreview>(endpoint + "?" + params, { headers: headers(), scope, signal: controller.signal });
      scope.assertCurrent(controller.signal);
      if (mine === generation) { preview = value; render(); save.disabled = false; }
    } catch (failure) { if (mine === generation) problem(failure); }
  };
  const onChange = (event: Event) => { if ((event.target as HTMLInputElement).name === "lifetime") void load(); else render(); };
  const submit = async (event: Event) => {
    event.preventDefault();
    if (save.disabled || !preview) return;
    save.disabled = true; error.hidden = true; status.textContent = uiText.text("workbench.authorization.saving");
    const body = { review_id: id, version, lifetime: lifetime(), mode: mode(), expected_version: preview.storage_version, scope_version: preview.scope_version };
    try {
      await molisWorkRequest(endpoint, { body, headers: headers(), scope, signal: controller.signal });
      scope.assertCurrent(controller.signal);
      changed = true; status.textContent = uiText.text("workbench.authorization.saved");
      window.dispatchEvent(new CustomEvent("molis:authorization-changed"));
    } catch (failure) {
      if (controller.signal.aborted) return;
      if ((failure as { status?: number }).status === 409) await load(); else save.disabled = false;
      problem(failure);
    }
  };
  const controls = [...dialog.querySelectorAll("[data-dialog-close]")];
  const end = () => {
    controller.abort(); scope.signal.removeEventListener("abort", close);
    form.removeEventListener("change", onChange); form.removeEventListener("submit", submit);
    for (const control of controls) control.removeEventListener("click", close);
    if (trigger.isConnected) trigger.focus();
    finish(changed);
  };
  form.reset(); preview = undefined; set("work", ""); set("scope", ""); set("mode-note", ""); set("lifetime-note", "");
  form.addEventListener("change", onChange); form.addEventListener("submit", submit);
  for (const control of controls) control.addEventListener("click", close);
  scope.signal.addEventListener("abort", close, { once: true });
  dialog.addEventListener("close", end, { once: true });
  dialog.showModal(); void load();
  return result;
}

/* ─── Parent-rendered review slots over framed pages ─── */

type ReviewMessage = Extract<FrameUp, { type: "review-show" | "review-layout" | "review-close" }>;

function validReviewQuery(query: UiPageReviewQuery): boolean {
  return Boolean(query && Array.isArray(query.runIds) && query.runIds.length <= 1000
    && query.runIds.every(id => typeof id === "string" && id.length <= 256)
    && [query.sessionId, query.workspaceId, query.runSession].every(id => id == null || typeof id === "string" && id.length <= 256)
    && (query.handing === undefined || query.handing === true) && (query.limit === undefined || Number.isSafeInteger(query.limit) && query.limit >= 0 && query.limit <= 1000));
}

/** The place the shell keeps itself, beside those the page keeps, which it numbers from 1. */
const HEAD = 0;
/** Less of the page than this under the head shows nothing of it. */
const PAGE_LEAST = 120;

/** `own`: the plugin's own page, where the person is brought to answer for it. */
export function pageReviews(port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement,
  pageId: string, route: (path: string) => string, host: FrameHost, visible: () => boolean, own: boolean) {
  type Slot = { holder: HTMLDivElement; content: HTMLDivElement; lifetime: FrameScope; signal: AbortSignal;
    show: ShowReviews; reportSize(): void; watch: ReturnType<ReturnType<typeof watchDecisions>> };
  const slots = new Map<number, Slot>(), boxes = new Map<number, FrameBox | null>();
  const queries = new Map<number, { query: UiPageReviewQuery; nonce: number }>();
  const waiting = new Map<number, (shown: boolean) => void>();
  const dialogs = pageDialogs(scope, uiText.text, true), watch = watchDecisions(scope, root, frame, visible);
  /** To the page, which knows of its own places alone. */
  const tell = (id: number, message: FrameDown) => { if (id !== HEAD && scope.alive) port.postMessage(message); };
  let wasShown = visible(), ready = false;
  const wait = (id: number) => new Promise<boolean>(resolve => { waiting.set(id, shown => { waiting.delete(id); resolve(shown); }); });
  const layout = frameLayout(scope, slots, {
    anchors: () => [frame],
    measure(moving) {
      const owner = frame.getBoundingClientRect();
      for (const [id, entry] of slots) {
        const box = boxes.get(id);
        // It stands in the shell's own page, above the plugin's.
        if (id === HEAD && visible()) { entry.holder.style.removeProperty("visibility"); entry.watch.moved(moving); continue; }
        if (!visible() || !validBox(box)) { entry.holder.style.visibility = "hidden"; entry.watch.moved(moving); continue; }
        entry.holder.style.removeProperty("visibility");
        overFrame(root, owner, entry.holder, entry.content, box, false);
        entry.watch.moved(moving);
      }
    },
  });
  const showEntry = async (id: number, entry: Slot, { query }: { query: UiPageReviewQuery }) => {
    await entry.show(entry.content, query.runIds.map(run_id => ({ run_id })), query.sessionId ?? null, query.workspaceId ?? null,
      { runSession: query.runSession, handing: query.handing, limit: query.limit }, { lifetime: entry.lifetime, signal: entry.signal });
    if (entry.signal.aborted || slots.get(id) !== entry) return;
    layout(); entry.reportSize();
  };
  const close = (id: number) => {
    waiting.get(id)?.(false); queries.delete(id); boxes.delete(id);
    const entry = slots.get(id); entry?.lifetime.dispose(); entry?.holder.remove(); slots.delete(id);
    if (id === HEAD) { root.style.removeProperty("--mw-review-head"); frame.inert = false; }
    layout();
  };
  scope.own(() => { for (const id of new Set([...slots.keys(), ...queries.keys(), ...waiting.keys()])) close(id); });
  const sync = (shown: boolean) => {
    if (shown === wasShown) return;
    wasShown = shown;
    if (!shown) { for (const entry of slots.values()) { entry.holder.style.visibility = "hidden"; entry.watch.moved(true); } return; }
    for (const wake of [...waiting.values()]) wake(true);
    layout();
    for (const [id, entry] of slots) {
      const latest = queries.get(id);
      if (latest) void showEntry(id, entry, latest).then(() => { if (queries.has(id)) tell(id, { type: "review-shown", id, nonce: latest.nonce }); }, () => {});
    }
    void head();
  };
  const readAgain = (id: number) => { const entry = slots.get(id), latest = queries.get(id); if (entry && latest) void showEntry(id, entry, latest).catch(() => {}); };
  // What the plugin asks outside a round comes and goes without the page knowing of it.
  scope.listen(document, "molis-work:attention", () => {
    if (visible()) for (const id of slots.keys()) if (queries.get(id)?.query.handing) readAgain(id);
    void head();
  });
  const mountSlot = (id: number): Slot => {
    const holder = document.createElement("div"), content = document.createElement("div"), atHead = id === HEAD;
    holder.dataset.hostReviewSlot = String(id);
    if (atHead) { holder.dataset.hostReviewHead = ""; content.hidden = true; }
    else {
      holder.style.cssText = "position:absolute;overflow:hidden;visibility:hidden;z-index:1;width:0;height:0";
      content.style.cssText = "position:absolute;background:var(--surface);width:320px";
    }
    holder.append(content);
    // What waits for the person is read, and reached by the keyboard, before the page under it.
    if (atHead) root.prepend(holder); else root.append(holder);
    const lifetime = host.mountPluginClient(holder); if (!lifetime) { holder.remove(); throw new Error("Review view unavailable"); }
    const watched = (atHead ? watchDecisions(scope, root, holder, visible) : watch)(holder, content, lifetime.signal);
    const show = agentReviews({ mountPluginClient: host.mountPluginClient, route,
      headers: () => ({ "x-molis-context-page": pageId }),
      // A press on a card the person had whole before them is the decision. Any other is asked about in the Host's own box.
      confirm: async text => watched.take() || await dialogs.confirm(text),
      permission: (trigger, reviewId, version) => openReviewPermission(trigger, reviewId, version, lifetime, route, () => ({ "x-molis-context-page": pageId })),
      onDecision: ({ receipt, error }) => {
        const outcome = error ? "unavailable" : receipt?.effect_uncertain ? "uncertain" : receipt?.status === "rejected" ? "rejected"
          : receipt?.reconciliation ? "reconciled" : receipt?.effect_error ? "failed" : receipt?.effect_settled ? "settled" : "pending";
        tell(id, { type: "review-decided", id, outcome });
      } });
    let reportedHeight: number | undefined;
    const reportSize = () => {
      if (!scope.alive || (!content.hidden && (!visible() || !content.hasChildNodes()))) return;
      let height = content.hidden ? 0 : Math.ceil(content.getBoundingClientRect().height);
      if (atHead) {
        const { paddingTop, paddingBottom } = getComputedStyle(holder);
        if (height) height += Math.ceil(parseFloat(paddingTop) + parseFloat(paddingBottom));
        // It stands over the page then, which is as it was once this is answered or folded.
        const whole = height > 0 && height > root.clientHeight - holder.offsetTop - PAGE_LEAST;
        frame.inert = holder.toggleAttribute("data-whole", whole);
        if (whole) height = 0;
      }
      if (height === reportedHeight) return;
      reportedHeight = height;
      if (atHead) root.style.setProperty("--mw-review-head", height + "px"); else tell(id, { type: "review-size", id, height });
    };
    const observer = new ResizeObserver(reportSize);
    observer.observe(content); if (atHead) observer.observe(root);
    lifetime.own(() => observer.disconnect());
    const entry: Slot = { holder, content, lifetime, show, signal: lifetime.signal, reportSize, watch: watched };
    slots.set(id, entry);
    lifetime.whenVisible(signal => { entry.signal = signal; });
    return entry;
  };
  /**
   * Work the plugin hands to another one waits for the person's yes while its call stands still. A page keeps a place for that card (`handing`); at the
   * head of one that keeps none the shell does, from the first such card on, so that what a notice brings the person to is there to be answered.
   */
  const keeps = () => [...queries].some(([id, { query }]) => id !== HEAD && query.handing);
  let looking = false, again = false;
  const head = async (): Promise<void> => {
    if (!own || !ready) return;
    if (keeps()) { if (queries.has(HEAD)) close(HEAD); return; }
    if (looking) { again = true; return; }
    if (queries.has(HEAD) || !visible()) return;
    looking = true;
    let waits = false;
    // What could not be read is said nowhere here: the notice that something waits stands, and the next change of what waits is looked at again.
    try { waits = (await molisWorkRequest<{ reviews: readonly unknown[] }>(route("/api/agent/reviews?handing=1&limit=0"), { scope, headers: { "x-molis-context-page": pageId } })).reviews.length > 0; } catch { /* The same. */ }
    looking = false;
    if (!scope.alive) return;
    if (waits && !keeps() && !queries.has(HEAD)) {
      queries.set(HEAD, { query: { runIds: [], handing: true, limit: 0 }, nonce: 1 });
      try { mountSlot(HEAD); readAgain(HEAD); } catch { close(HEAD); }
    } else if (again) { again = false; return head(); }
    again = false;
  };
  const kept = (held: { readonly size: number; has(id: number): boolean }) => held.size - Number(held.has(HEAD));
  const receive = async (message: ReviewMessage) => {
    if (!isSafePositiveId(message.id) || (message.type === "review-show" && !isSafePositiveId(message.nonce))) return;
    const id = message.id;
    if (message.type === "review-close") { close(id); void head(); return; }
    if (message.type === "review-layout") { boxes.set(id, message.box); layout(); return; }
    try {
      scope.assertCurrent();
      if (!validReviewQuery(message.query) || (!queries.has(id) && kept(queries) >= 8)) throw new Error("Review view unavailable");
      queries.set(id, { query: message.query, nonce: message.nonce });
      if (message.query.handing) void head();
      if (waiting.has(id)) return;
      if (!visible() && (!(await wait(id)) || !queries.has(id))) return;
      await checkPageGrant(route, pageId, scope);
      scope.assertCurrent();
      if (!queries.has(id)) return;
      if (!visible() && (!(await wait(id)) || !queries.has(id))) return;
      if (!slots.has(id) && kept(slots) >= 8) throw new Error("Review view unavailable");
      const entry = slots.get(id) ?? mountSlot(id);
      const latest = queries.get(id);
      if (!latest) return;
      await showEntry(id, entry, latest);
      tell(id, { type: "review-shown", id, nonce: latest.nonce });
    } catch (error) {
      tell(id, { type: "review-shown", id, nonce: message.nonce, error: error instanceof Error ? error.message : "Review view unavailable" });
    }
  };
  return Object.assign(receive, { sync, /** The page is up, with the places it keeps from the start. */ ready() { ready = true; void head(); } });
}

/* ─── Plugin project-approval mediation (C-08) ─── */

type ProjectReviewMessage = Extract<FrameUp, { type: "project-review-request" | "project-review-decide" }>;

async function readProjectReviewResponse(response: Response): Promise<UiProjectReviewResponse> {
  const text = await response.text();
  let body: unknown = null;
  try { body = text ? JSON.parse(text) : null; } catch { body = null; }
  return { ok: response.ok, status: response.status, text, body };
}

function isOwnAction(action: unknown, pluginId: string): action is { capability_id: string; provider_id: string } {
  const record = plainRecord(action);
  return Boolean(record && typeof record.capability_id === "string" && record.capability_id.length > 0 && record.capability_id.length <= 200
    && record.provider_id === pluginId);
}

export function pageProjectReview(
  port: MessagePort, scope: FrameScope, root: HTMLElement, frame: HTMLIFrameElement,
  pluginId: string, pageId: string, route: (path: string) => string, visible: () => boolean,
  consumeGesture: FrameGestureCheck = fallbackGestureCheck, now: () => number = () => Date.now(),
) {
  const references = new Map<string, { reference: unknown; canDecideWithoutGesture: boolean; decideExpiresAt: number }>();
  const revokeDecideGrants = () => { for (const entry of references.values()) entry.canDecideWithoutGesture = false; };
  const revokeDecideIfUnfocused = () => { if (document.activeElement !== frame || !scope.visible) revokeDecideGrants(); };
  if (typeof window !== "undefined") scope.listen(window, "blur", revokeDecideGrants);
  if (typeof document !== "undefined") {
    scope.listen(document, "focusin", revokeDecideIfUnfocused);
    scope.listen(document, "pointerdown", revokeDecideIfUnfocused);
  }
  scope.whenVisible(() => () => revokeDecideGrants());
  scope.own(() => references.clear());
  const reply = (id: number, result: UiProjectReviewResponse) => {
    if (scope.alive) port.postMessage({ type: "project-review-result", id, result } satisfies FrameDown);
  };
  const fail = (id: number, message: string, status = 0, textKey?: string) => {
    if (scope.alive) port.postMessage({ type: "project-review-result", id, error: message, ...(textKey ? { text_key: textKey } : {}), status } satisfies FrameDown);
  };
  const forbidden = (id: number) => fail(id, uiText.text("workbench.plugin-frame.project-review-forbidden"), 403, "workbench.plugin-frame.project-review-forbidden");
  const invalid = (id: number) => fail(id, uiText.text("workbench.plugin-frame.project-review-invalid"), 400, "workbench.plugin-frame.project-review-invalid");
  const isStillFocused = () => scope.alive && root.isConnected && !frame.hidden && visible() && document.activeElement === frame;

  return async (message: ProjectReviewMessage): Promise<void> => {
    const id = message.id;
    if (!isSafePositiveId(id)) return;
    if (!isStillFocused()) { revokeDecideGrants(); forbidden(id); return; }
    const heldForDecide = message.type === "project-review-decide" && typeof message.reference_token === "string" ? references.get(message.reference_token) : undefined;
    if (message.type === "project-review-request") {
      if (!consumeGesture(message.credential, { requireFocus: true })) { forbidden(id); return; }
    } else if (message.credential !== undefined) {
      if (heldForDecide) heldForDecide.canDecideWithoutGesture = false;
      if (!consumeGesture(message.credential, { requireFocus: true })) { forbidden(id); return; }
    } else {
      const authorized = Boolean(heldForDecide?.canDecideWithoutGesture && now() <= heldForDecide.decideExpiresAt);
      if (heldForDecide) heldForDecide.canDecideWithoutGesture = false;
      if (!authorized) { forbidden(id); return; }
    }
    try {
      await checkPageGrant(route, pageId, scope);
      scope.assertCurrent();
      if (!isStillFocused()) { revokeDecideGrants(); forbidden(id); return; }
      if (message.type === "project-review-request") {
        if (!isOwnAction(message.action, pluginId) || typeof message.request_id !== "string" || !message.request_id || message.request_id.length > 256
          || !plainRecord(message.draft)) { invalid(id); return; }
        const response = await molisWorkRequest<Response>(route("/api/project-approvals/request"), {
          method: "POST", as: "response", scope, body: { action: message.action, request_id: message.request_id, draft: message.draft },
        });
        scope.assertCurrent();
        const parsed = await readProjectReviewResponse(response);
        if (parsed.ok && parsed.body && typeof parsed.body === "object" && "reference" in parsed.body) {
          const token = crypto.randomUUID();
          references.set(token, { reference: (parsed.body as { reference: unknown }).reference, canDecideWithoutGesture: isStillFocused(), decideExpiresAt: now() + INTERACTION_CREDENTIAL_TTL_MS });
          if (references.size > 64) { const oldest = references.keys().next().value; if (oldest !== undefined) references.delete(oldest); }
          const sanitized: Record<string, unknown> = { ...(parsed.body as Record<string, unknown>), reference_token: token };
          delete sanitized.reference;
          reply(id, { ...parsed, body: sanitized, text: JSON.stringify(sanitized) });
          return;
        }
        reply(id, parsed);
        return;
      }
      const held = heldForDecide ?? (typeof message.reference_token === "string" ? references.get(message.reference_token) : undefined);
      if (!held || typeof message.choice_id !== "string" || !message.choice_id || message.choice_id.length > 100
        || typeof message.request_key !== "string" || !message.request_key || message.request_key.length > 256) { invalid(id); return; }
      const response = await molisWorkRequest<Response>(route("/api/project-approvals/decide"), {
        method: "POST", as: "response", scope, body: { reference: held.reference, choice_id: message.choice_id, request_key: message.request_key },
      });
      scope.assertCurrent();
      const decided = await readProjectReviewResponse(response);
      if (decided.ok) references.delete(message.reference_token);
      reply(id, decided);
    } catch (error) {
      if (!scope.alive) return;
      const err = error as { message?: string; status?: number };
      const status = typeof err?.status === "number" ? err.status : 0;
      if (err?.message) fail(id, err.message, status);
      else fail(id, uiText.text("workbench.plugin-frame.project-review-failed"), status, "workbench.plugin-frame.project-review-failed");
    }
  };
}

export function childProjectReview(port: MessagePort, scope: FrameScope, takeCredential?: TakeInteractionCredential): UiProjectReviewPort {
  const rpc = createPortRpc<UiProjectReviewResponse>(port, scope, raw => {
    const message = raw as FrameDown;
    if (!message || message.type !== "project-review-result") return null;
    if (message.result) return { id: message.id, resolveValue: message.result };
    const error = new Error(message.error || "Project review request failed") as Error & { status?: number; text_key?: string };
    error.status = message.status ?? 0;
    if (message.text_key) error.text_key = message.text_key;
    return { id: message.id, error };
  }, () => new DOMException("View closed", "AbortError"));
  return {
    request: (input, signal) => rpc(id => {
      const credential = takeCredential?.();
      port.postMessage({ type: "project-review-request", id, action: input.action, request_id: input.request_id, draft: input.draft, ...(credential ? { credential } : {}) } satisfies FrameUp);
    }, { signal }),
    decide: (input, signal) => rpc(id => {
      const credential = takeCredential?.();
      port.postMessage({ type: "project-review-decide", id, reference_token: input.reference_token, choice_id: input.choice_id, request_key: input.request_key, ...(credential ? { credential } : {}) } satisfies FrameUp);
    }, { signal }),
  };
}
