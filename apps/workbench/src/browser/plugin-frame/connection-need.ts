import { isPluginConnectionRecordKey } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import { type UiConnectionNeedOutcome, type UiConnectionNeedTarget, type UiConnectionSlotChoice, type UiConnectionSlotRequest, type UiPageData, type UiStageProjection } from "@molis-ai/molis-work-contracts/platform/ui";
import type { ConnectorConnectionView } from "@molis-ai/molis-work-contracts/services/connector-host";
import { isAbortError } from "@molis-ai/molis-work-plugin-sdk/browser";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { CONNECTION_NEED_HEIGHTS, connectionNeedHtml, isConnectionLoginUrl, type ConnectionNeedStage, type ConnectionNeedView } from "../../connection-need-card.js";
import { childFramedAreaRequest, gateFramedAreaPress, type FramedArea, type PageFramedAreas } from "./framed-area.js";
import { isSafePositiveId } from "./port-rpc.js";
import { outerWindow } from "../outer-window.js";
import { subscribeShellEvents } from "../shell-event-stream.js";
import type { ConnectionNeedDown, ConnectionNeedUp, FrameDown, FrameScope, FrameUp, Translate } from "./types.js";

const CONNECTION_NEED_UNAVAILABLE = "Unavailable";

type Choice = { connection_id: string; label: string; auth_method: string; state: string };
type Read = { service_id: string; service_title: string; reason?: string; connection: Choice | null; disabled?: true;
  authorization?: { authorization_id: string; status: string; url: string; method: string; generation?: string } };
type Auth = { id: string; url: string; relogin: boolean; generation?: string; check?: () => void; unavailable?: boolean; unlisten?: () => void };
const stopAuth = (entry: Entry) => { entry.auth?.unlisten?.(); entry.auth = undefined; };
interface Entry extends ConnectionNeedView {
  id: number; readonly key: string; readonly target: UiConnectionNeedTarget; readonly area: FramedArea;
  readonly heights: { narrow: number; wide: number }; read: Read | null; failure?: unknown; auth?: Auth; other?: Choice; saved?: true;
}

const closed = () => new DOMException("Card closed", "AbortError");
const SLOT = /^[a-z][a-z0-9-]{0,63}$/u, KEY = "[data-connection-need-key]";

export function needTarget(value: unknown): UiConnectionNeedTarget | null {
  const target = (value && typeof value === "object" && !Array.isArray(value) ? value : {}) as Record<string, unknown>;
  const names = Object.keys(target).sort().join(), { slot_id: slot, record_key: record } = target;
  return target.kind === "slot" && typeof slot === "string" && SLOT.test(slot) && (names === "kind,slot_id" || names === "kind,record_key,slot_id" && isPluginConnectionRecordKey(record))
    ? { kind: "slot", slot_id: slot, ...(typeof record === "string" ? { record_key: record } : {}) } : null;
}

function startStage(entry: Entry): ConnectionNeedStage {
  if (entry.read!.connection) return entry.read!.disabled ? "disabled" : "expired";
  return entry.accounts.length ? "choose" : "ask";
}

interface Card {
  readonly t: Translate; readonly scope: FrameScope;
  live(entry: Entry): boolean; draw(entry: Entry): void; act(entry: Entry, work: () => Promise<void>): Promise<void>;
  host<T>(entry: Entry, body: Record<string, unknown>): Promise<T>;
  settings<T>(path: string, body?: unknown, method?: "PATCH" | "DELETE"): Promise<T>;
  settle(entry: Entry, answer: Read): void; fail(entry: Entry, note?: string): void;
  load(entry: Entry): Promise<void>; offered(read: Read): Promise<ConnectorConnectionView[]>; put(entry: Entry, connection_id: string): Promise<void>;
}

function loginSteps(c: Card) {
  const { t, live, settings } = c;
  // Saving an account and using it here are distinct operations. Only the latter can be checked again without credentials.
  const afterSave = async (entry: Entry, use: () => Promise<void>) => {
    stopAuth(entry);
    entry.saved = true;
    try { await use(); }
    catch (error) { entry.stage = "saved"; throw error; }
  };
  const watch = (entry: Entry, auth: Auth) => {
    let reading = false, again = false, lost = false, timer: number | undefined, expires = 0;
    const check = async () => {
      if (!live(entry) || entry.auth !== auth) return;
      if (reading) { again = true; return; }
      clearTimeout(timer);
      reading = true;
      try { await read(); } finally {
        reading = false;
        if (live(entry) && entry.auth === auth) {
          if (again) { again = false; void check(); }
          else {
            // Only the Host knows whether sign-in completed just before expiry.
            const delay = expires > Date.now() ? Math.min(30_000, expires - Date.now() + 100) : 30_000;
            timer = window.setTimeout(() => void check(), delay);
          }
        }
      }
    };
    const read = async () => {
      let state: { status: string; connection_id?: string; expires_at?: number };
      try { state = await settings("authorizations/" + encodeURIComponent(auth.id)); }
      catch (error) {
        if (!live(entry) || entry.auth !== auth || isAbortError(error)) return;
        if ((error as { status?: number }).status !== 404) {
          auth.unavailable = true;
          entry.note = t("workbench.connection-need-card.unreachable");
          entry.danger = true;
          c.draw(entry); entry.area.unread();
          return;
        }
        state = { status: "expired" };
      }
      if (!live(entry) || entry.auth !== auth) return;
      expires = state.expires_at ?? 0;
      if (["cancelled", "failed", "expired"].includes(state.status)) {
        stopAuth(entry);
        c.fail(entry, state.status === "expired" ? t("workbench.connection-need-card.elapsed") : undefined);
        c.draw(entry); entry.area.unread(); return;
      }
      if (state.status !== "connected") {
        if (auth.unavailable) { auth.unavailable = false; entry.note = ""; entry.danger = false; c.draw(entry); }
        return;
      }
      await c.act(entry, () => afterSave(entry, async () => {
        const now = await c.host<Read>(entry, { operation: "read" }), id = state.connection_id;
        if (!live(entry)) return;
        // A different binding after sign-in is not the one on which the person started. Keep the saved account, never move that new binding.
        if (auth.relogin && now.connection?.connection_id !== entry.read!.connection?.connection_id) { entry.stage = "saved"; return; }
        if (now.connection?.state !== "connected" && auth.relogin && id && id !== now.connection?.connection_id) {
          const row = (await c.offered(now)).find(item => item.connection_id === id);
          entry.other = { connection_id: id, label: row ? row.account_label || row.display_name : "", auth_method: "", state: "connected" }; entry.stage = "other"; return;
        }
        if (now.connection?.state === "connected" || !id) c.settle(entry, now); else await c.put(entry, id);
      }));
    };
    const stream = subscribeShellEvents({
      frame(frame) { if (frame.kind === "reset" || frame.kind === "platform" && frame.topic === "connections") void check(); },
      status(state) { if (state === "lost") lost = true; else if (state === "open" && lost) { lost = false; void check(); } },
    });
    const unfocus = c.scope.listen(window, "focus", () => void check());
    auth.check = () => {
      if (reading) return;
      entry.note = t("workbench.connection-need-card.checking");
      entry.danger = false; c.draw(entry);
      void check();
    };
    auth.unlisten = () => { clearTimeout(timer); stream.close(); unfocus(); };
    void check();
  };
  const connect = (entry: Entry, relogin: boolean) => {
    const external = globalThis.molisWorkOpenExternalUrl, popup = external ? null : window.open("", "_blank");
    if (popup) popup.opener = null;
    const again = relogin ? { connection_id: entry.read!.connection!.connection_id } : {};
    void c.act(entry, async () => { try {
      const prepared = await c.host<Read>(entry, { operation: "prepare", ...again }), setup = prepared.authorization!;
      if (!live(entry)) throw closed();
      if (setup.method !== "oauth") { popup?.close(); stopAuth(entry); entry.auth = { id: setup.authorization_id, generation: setup.generation, url: "", relogin }; entry.stage = "key"; return; }
      const started = await settings<{ authorization_url: string; authorization_id?: string }>("methods/oauth/start", { service_id: prepared.service_id, display_name: prepared.service_title, setup_id: setup.authorization_id, ...again });
      const url = started.authorization_url;
      if (!isConnectionLoginUrl(url)) throw new Error(t("common.connection-need.service-returned-invalid-authorization-address-please-retry"));
      if (!live(entry)) throw closed();
      stopAuth(entry);
      const auth: Auth = entry.auth = { id: started.authorization_id ?? setup.authorization_id, url, relogin };
      try {
        if (external) await external(url);
        else if (popup && !popup.closed) popup.location.replace(url);
        else entry.note = t("common.connection-need.browser-blocked-new-window-click-open-sign-page");
      } catch (error) {
        popup?.close();
        if (!isAbortError(error)) { entry.danger = true; entry.note = t("workbench.connection-need-card.open-failed"); }
      }
      if (!live(entry) || entry.auth !== auth) return;
      entry.stage = "running"; watch(entry, auth);
    } catch (error) { popup?.close(); throw error; } });
  };
  const save = (entry: Entry) => {
    const input = entry.area.surface?.querySelector<HTMLInputElement>(KEY), value = input?.value.trim() ?? "";
    if (!value) { input?.focus(); return; }
    void c.act(entry, async () => {
      const auth = entry.auth!, read = entry.read!, body = { token: value, setup_id: auth.id };
      const saved = await (auth.relogin ? settings<{ connection: { connection_id: string } }>("connections/" + encodeURIComponent(read.connection!.connection_id), body, "PATCH")
        : settings<{ connection: { connection_id: string } }>("connections", { ...body, service_id: read.service_id, display_name: read.service_title, generation: auth.generation }));
      if (!live(entry)) return;
      await afterSave(entry, async () => {
        if (auth.relogin) { const now = await c.host<Read>(entry, { operation: "read" }); if (live(entry)) c.settle(entry, now); }
        else await c.put(entry, saved.connection.connection_id);
      });
    });
  };
  return { connect, save };
}

type ConnectionNeedTrip = (service_id: string, slot: { slot_id: string; record_key?: string }, back: () => void) => void;

function createConnectionCard(
  scope: FrameScope, t: Translate, owner: string, pageId: string,
  route: (path: string) => string, send: (kind: string, id: number, more?: object) => void,
  entries: Map<string, Entry>, refused: Set<string>, trip: ConnectionNeedTrip,
) {
  const ask = <T>(target: UiConnectionNeedTarget, body: Record<string, unknown>, expected?: string) => molisWorkRequest<T>(route("/api/host/plugin-page-connection"),
    { body: { target, ...body }, headers: { "x-molis-context-page": pageId, ...(expected ? { "x-molis-expected-connection": expected } : {}) }, scope });
  const live = (entry: Entry) => scope.alive && entries.get(entry.key) === entry;
  const settings: Card["settings"] = (path, body, method) => molisWorkRequest("/api/settings/connectors/" + path, { scope, ...(body === undefined ? {} : { body }), ...(method ? { method } : {}) });
  const offered = async (read: Read) => (await settings<{ connections: Array<ConnectorConnectionView | { project_id: string }> }>("connections?service_id=" + encodeURIComponent(read.service_id)))
    .connections.filter((row): row is ConnectorConnectionView => !("project_id" in row) && row.state === "connected"
      && row.connection_id !== read.connection?.connection_id && !row.target_origin);
  const draw = (entry: Entry) => {
    const surface = entry.area.surface;
    if (!surface || !live(entry)) return;
    const typed = surface.querySelector<HTMLInputElement>(KEY)?.value ?? "";
    surface.dataset.stage = entry.stage;
    entry.area.redraw(connectionNeedHtml(t, owner, entry as ConnectionNeedView & { read: Read }));
    if (entry.danger && entry.failure) {
      const note = surface.querySelector(".connection-need-area__note");
      if (note) molisWorkRequest.show(note, entry.failure, entry.note);
    }
    const key = surface.querySelector<HTMLInputElement>(KEY); if (key) key.value = typed;
  };
  const fold = (entry: Entry, line: string, outcome?: UiConnectionNeedOutcome) => {
    stopAuth(entry);
    const held = entry.area.surface?.contains(document.activeElement);
    if (outcome && !entry.answered) { entry.answered = true; send("done", entry.id, { outcome }); }
    entry.heights.narrow = entry.heights.wide = CONNECTION_NEED_HEIGHTS.line;
    entry.stage = "line"; entry.line = line; entry.busy = false; draw(entry);
    if (held) entry.area.surface?.querySelector<HTMLElement>("[role=status]")?.focus({ preventScroll: true });
  };
  const c: Card = {
    t, scope, live, draw, host: (entry, body) => ask(entry.target, body), settings, offered,
    settle: (entry, answer) => {
      const bound = answer.connection;
      if (bound?.state === "connected") fold(entry, t("common.connection-need.name-connected-account", { name: entry.read!.service_title, account: bound.label }), { status: "connected", account: { label: bound.label } });
      else { entry.read = answer; entry.stage = startStage(entry); }
    },
    fail: (entry, note) => { entry.note = note || t("common.connection-need.not-connected-nothing-changed-here-can-try-again"); entry.danger = true; if (entry.stage === "running") entry.stage = startStage(entry); },
    load: async entry => { const read = entry.read = await ask<Read>(entry.target, { operation: "read" }); entry.accounts = await offered(read); },
    put: async (entry, connection_id) => {
      const bound = entry.read!.connection;
      const answer = bound && bound.connection_id !== connection_id
        ? await ask<Read>(entry.target, { operation: "switch", connection_id }, bound.connection_id)
        : await ask<Read>(entry.target, { operation: "bind", connection_id });
      if (live(entry)) c.settle(entry, answer);
    },
    act: async (entry, work) => {
      entry.busy = true; entry.note = ""; entry.danger = false; entry.failure = undefined; draw(entry);
      try { await work(); }
      catch (error) {
        const failure = error as { code?: string };
        if (!live(entry) || isAbortError(error)) return;
        if (entry.stage === "saved") { entry.failure = error; entry.danger = true; return; }
        if (failure.code === "connector.setup.unsupported") { entry.stage = "unsupported"; return; }
        entry.failure = error;
        c.fail(entry, failure.code === "connector.check.rate_limited" ? t("common.connection-need.name-limiting-requests-right-now-so-key-wasn", { name: entry.read!.service_title }) : undefined);
      } finally { if (live(entry) && entry.busy) { entry.busy = false; if (entry.stage !== "line") { draw(entry); entry.area.unread(); } } }
    },
  };
  const { connect, save } = loginSteps(c);
  const begin = async (entry: Entry) => {
    Object.assign(entry.heights, { narrow: CONNECTION_NEED_HEIGHTS.narrow, wide: CONNECTION_NEED_HEIGHTS.wide });
    await c.load(entry); if (!live(entry)) return;
    entry.note = ""; entry.danger = false; entry.failure = undefined; c.settle(entry, entry.read!);
    if (entry.stage !== "line") { entry.busy = false; draw(entry); entry.area.unread(); }
  };
  const steps: Record<string, (entry: Entry) => void> = {
    cancel: entry => {
      if (entry.auth) void c.settings("authorizations/" + encodeURIComponent(entry.auth.id), undefined, "DELETE").catch(() => undefined);
      refused.add(entry.key);
      fold(entry, entry.saved ? t("common.connection-need.saved-cancelled") : t("common.connection-need.not-connected-nothing-changed-here"), { status: "cancelled" });
    },
    connect: entry => connect(entry, false), save,
    other: entry => { entry.stage = "choose"; draw(entry); },
    relogin: entry => { if (entry.stage === "expired") connect(entry, true); },
    enable: entry => {
      const bound = entry.read?.connection;
      if (entry.stage === "disabled" && bound) void c.act(entry, async () => {
        const answer = await ask<Read>(entry.target, { operation: "enable" }, bound.connection_id);
        if (live(entry)) c.settle(entry, answer);
      });
    },
    switch: entry => { const other = entry.other; if (other) void c.act(entry, () => c.put(entry, other.connection_id)); },
    recheck: entry => entry.auth?.check?.(),
    reopen: entry => {
      const target = entry.auth?.url;
      if (!target || !isConnectionLoginUrl(target)) return;
      const auth = entry.auth, openExternal = globalThis.molisWorkOpenExternalUrl;
      void (async () => {
        try {
          if (typeof openExternal === "function") await openExternal(target);
          else window.open(target, "_blank", "noopener,noreferrer");
          if (!live(entry) || entry.auth !== auth || auth?.unavailable) return;
          entry.note = ""; entry.danger = false;
        } catch (error) {
          if (!live(entry) || entry.auth !== auth || isAbortError(error)) return;
          entry.note = t("workbench.connection-need-card.open-failed"); entry.danger = true;
        }
        draw(entry); entry.area.unread();
      })();
    },
    retry: entry => void c.act(entry, () => begin(entry)),
    settings: entry => trip(entry.read!.service_id, { slot_id: entry.target.slot_id, ...(entry.target.record_key ? { record_key: entry.target.record_key } : {}) },
      () => { if (live(entry)) steps.retry!(entry); }),
  };
  const press = (entry: Entry, event: MouseEvent) => {
    const name = gateFramedAreaPress(event, entry.area, () => !entry.busy && live(entry) && Boolean(entry.read), () => send("reveal", entry.id), reason => {
      entry.note = reason === "moved" ? t("common.connection-need.just-moved-press-again") : t("common.connection-need.show-whole-area-first");
      entry.danger = false; draw(entry);
    });
    if (!name) return;
    const id = name.slice(4);
    if (name.startsWith("use:")) { if (entry.accounts.some(row => row.connection_id === id)) void c.act(entry, () => c.put(entry, id)); }
    else if (Object.hasOwn(steps, name)) steps[name]!(entry);
  };
  return { ask, offered, draw, press, settle: c.settle };
}

export function pageConnectionNeed(port: MessagePort, scope: FrameScope, areas: PageFramedAreas, pageId: string, route: (path: string) => string, translate: Translate, owner: string, trip: ConnectionNeedTrip) {
  const entries = new Map<string, Entry>(), refused = new Set<string>();
  const opening = new Map<string, Extract<ConnectionNeedUp, { type: "connection-need-open" }>>();
  const send = (kind: string, id: number, more: object = {}) => { if (scope.alive) port.postMessage({ type: "connection-need-" + kind, id, ...more } as ConnectionNeedDown); };
  const card = createConnectionCard(scope, translate, owner, pageId, route, send, entries, refused, trip);
  const byId = (id: number) => [...entries.values()].find(entry => entry.id === id);
  const close = (key: string) => { const entry = entries.get(key); if (!entry) return; stopAuth(entry); entry.area.close(); entries.delete(key); };
  scope.own(() => { opening.clear(); for (const key of [...entries.keys()]) close(key); });

  const open = async (message: Extract<ConnectionNeedUp, { type: "connection-need-open" }>) => {
    const target = Object.keys(message).length === 3 ? needTarget(message.target) : null, key = JSON.stringify(target);
    const fail = () => send("done", message.id, { error: CONNECTION_NEED_UNAVAILABLE });
    if (!target || byId(message.id) || [...opening.values()].some(item => item.id === message.id) || !scope.visible) { fail(); return; }
    const existing = entries.get(key);
    if (existing && !existing.answered) {
      send("done", existing.id, { error: "AbortError" }); existing.id = message.id; existing.area.layout(null);
      if (existing.area.height >= 0) send("size", message.id, { height: existing.area.height });
      send("shown", message.id, { service: existing.read!.service_title }); send("reveal", message.id);
      return;
    }
    if (existing) close(key);
    let read: Read, accounts: ConnectorConnectionView[] = [];
    const previous = opening.get(key);
    if (previous) send("done", previous.id, { error: "AbortError" });
    opening.set(key, message);
    try {
      read = await card.ask<Read>(target, { operation: "read" });
      if (opening.get(key) === message && read.connection?.state !== "connected" && !refused.has(key)) accounts = await card.offered(read);
    } catch { if (opening.get(key) === message) { opening.delete(key); fail(); } return; }
    if (opening.get(key) !== message) return;
    opening.delete(key);
    if (!scope.alive || !scope.visible) { fail(); return; }
    if (read.connection?.state === "connected") { send("done", message.id, { outcome: { status: "connected", account: { label: read.connection.label } } }); return; }
    const heights = { narrow: CONNECTION_NEED_HEIGHTS.narrow, wide: CONNECTION_NEED_HEIGHTS.wide } as { narrow: number; wide: number };
    let draft = "";
    const area = areas.open({ heights, onHeight: height => send("size", entries.get(key)?.id ?? message.id, { height }),
      mount(surface) {
        surface.className = "mw-platform-area connection-need-area";
        surface.dataset.connectionNeedArea = "";
        surface.setAttribute("aria-label", translate("common.connection-need.connect-name-owner", { name: read.service_title, owner }));
        surface.addEventListener("click", event => card.press(entry, event));
        card.draw(entry);
        const input = surface.querySelector<HTMLInputElement>(KEY);
        if (input) input.value = draft;
        draft = "";
        return () => { draft = surface.querySelector<HTMLInputElement>(KEY)?.value ?? ""; };
      },
    });
    const entry: Entry = { id: message.id, key, target, area, heights, read, stage: "ask", accounts, note: "", danger: false, busy: false, answered: false };
    entries.set(key, entry);
    if (refused.has(key)) { heights.narrow = heights.wide = CONNECTION_NEED_HEIGHTS.line; entry.stage = "line"; entry.line = translate("common.connection-need.not-connected"); }
    else card.settle(entry, read);
    send("shown", entry.id, { service: read.service_title });
  };
  return (message: ConnectionNeedUp) => {
    if (!message || !isSafePositiveId(message.id)) return;
    if (message.type === "connection-need-open") { void open(message); return; }
    if (message.type === "connection-need-close") {
      for (const [key, pending] of opening) if (pending.id === message.id) opening.delete(key);
    }
    const entry = byId(message.id); if (!entry) return;
    if (message.type === "connection-need-close") close(entry.key);
    else if (message.type === "connection-need-layout") entry.area.layout(message.box);
  };
}

type ChildConnectionNeed = (place: HTMLElement, target: UiConnectionNeedTarget, options?: { signal?: AbortSignal }) => Promise<UiConnectionNeedOutcome>;
const childNeeds = new WeakMap<MessagePort, ChildConnectionNeed>();

export function childConnectionNeed(port: MessagePort, scope: FrameScope): ChildConnectionNeed {
  const made = childNeeds.get(port);
  if (made) return made;
  const ask = childFramedAreaRequest<UiConnectionNeedTarget, UiConnectionNeedOutcome, ConnectionNeedUp, ConnectionNeedDown>(port, scope, {
    prefix: "connection-need-", unavailable: CONNECTION_NEED_UNAVAILABLE, closedMessage: "Card closed", restoreLabel: true,
    makeOpen: (id, target) => ({ type: "connection-need-open", id, target }),
    makeLayout: (id, box) => ({ type: "connection-need-layout", id, box }),
    makeClose: id => ({ type: "connection-need-close", id }),
    onShown: (element, said) => {
      element.setAttribute("role", "note");
      element.setAttribute("aria-label", uiText.text("common.connection-need.name-needs-be-connected-here-connection-card-page", { name: String(said.service) }));
    },
    normalizeOutcome: outcome => outcome.status === "connected" ? { status: "connected", account: { label: String(outcome.account.label) } } : { status: "cancelled" },
  });
  childNeeds.set(port, ask);
  return ask;
}

/* ─── Connection slot picker ─── */

export function childConnectionSlot(port: MessagePort, scope: FrameScope) {
  let sequence = 0;
  const need = childConnectionNeed(port, scope);
  const pending = new Map<number, { finish(value: UiConnectionSlotChoice | null, error?: Error, card?: true): void; cancel(): void }>();
  scope.own(() => { for (const waiter of [...pending.values()]) waiter.cancel(); });
  port.addEventListener("message", (event: MessageEvent<FrameDown>) => {
    if (event.data.type !== "connection-slot") return;
    pending.get(event.data.id)?.finish(event.data.value ?? null, event.data.error ? new Error(event.data.error) : undefined, event.data.need);
  });
  const choose = (query: UiConnectionSlotRequest<HTMLElement>): Promise<UiConnectionSlotChoice | null> => new Promise((resolve, reject) => {
    scope.assertCurrent(); query.signal?.throwIfAborted();
    const id = ++sequence, box = query.mode === "choose" ? query.anchor.getBoundingClientRect() : undefined;
    const finish = (value: UiConnectionSlotChoice | null, error?: Error, card?: true) => {
      if (!pending.delete(id)) return;
      query.signal?.removeEventListener("abort", cancel);
      if (error) reject(error); else if (!card) resolve(value); else resolve(connectHere(query));
    };
    const cancel = () => { port.postMessage({ type: "connection-slot-cancel", id } satisfies FrameUp); finish(null, new DOMException("View changed", "AbortError")); };
    pending.set(id, { finish, cancel }); query.signal?.addEventListener("abort", cancel, { once: true });
    port.postMessage({ type: "connection-slot", id, mode: query.mode, slot_id: query.slot_id, record_key: query.record_key,
      ...(box ? { box: { x: box.x, y: box.y, width: box.width, height: box.height } } : {}) } satisfies FrameUp);
  });
  const connectHere = async (query: UiConnectionSlotRequest<HTMLElement>): Promise<UiConnectionSlotChoice | null> => {
    if (query.mode !== "choose") return null;
    const place = document.createElement("div"); query.anchor.after(place);
    try {
      const outcome = await need(place, { kind: "slot", slot_id: query.slot_id, record_key: query.record_key }, query.signal ? { signal: query.signal } : {});
      return outcome.status === "connected" ? await choose({ ...query, mode: "read" }) : null;
    } finally { place.remove(); }
  };
  return choose;
}

export function pageConnectionSlot(port: MessagePort, scope: FrameScope, frame: HTMLIFrameElement, pageId: string, route: (path: string) => string) {
  let records: UiStageProjection["connection_slots"];
  const project = (page: UiPageData) => {
    if (page.object) return page;
    const entries = (page.data as UiStageProjection | undefined)?.connection_slots;
    records = Array.isArray(entries) ? entries : undefined;
    return page;
  };
  let current: { id: number; finish(value: UiConnectionSlotChoice | null): void } | null = null;
  const cancel = (id?: number) => { if (current && (id === undefined || current.id === id)) current.finish(null); };
  scope.own(cancel); scope.whenVisible(() => () => cancel());
  scope.observe(new MutationObserver(() => { if (frame.hidden) cancel(); }), frame, { attributes: true, attributeFilter: ["hidden"] });
  const receive = async (message: Extract<FrameUp, { type: "connection-slot" }>): Promise<void> => {
    cancel();
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const controller = new AbortController(); let popup: HTMLDialogElement | undefined, settled = false;
    const finish = (value: UiConnectionSlotChoice | null, error?: string, need?: true) => {
      if (settled) return; settled = true; controller.abort(); popup?.remove();
      if (current === request) current = null;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
      if (scope.alive) port.postMessage({ type: "connection-slot", id: message.id, value, ...(error ? { error } : {}), ...(need ? { need } : {}) } satisfies FrameDown);
    };
    const request = { id: message.id, finish }; current = request;
    const check = () => { scope.assertCurrent(); if (!scope.visible || frame.hidden || current !== request || settled || controller.signal.aborted) throw new DOMException("View changed", "AbortError"); };
    const read = async (mode: "read" | "bind", connection_id?: string) => {
      check(); if (!records?.some(row => row?.slot_id === message.slot_id && row.record_key === message.record_key)) throw new Error(uiText.text("common.connection-slot.previous-connection-no-longer-available"));
      const result = await molisWorkRequest<{ service_id: string; connection: UiConnectionSlotChoice | null }>(route("/api/host/plugin-page-slot"), {
        headers: { "x-molis-context-page": pageId }, scope, signal: controller.signal,
        body: { slot_id: message.slot_id, record_key: message.record_key, mode, ...(connection_id ? { connection_id } : {}) },
      }); check(); return result;
    };
    try {
      check(); if (!["read", "choose"].includes(message.mode) || typeof message.slot_id !== "string" || typeof message.record_key !== "string") throw new Error(uiText.text("common.connection-slot.previous-connection-no-longer-available"));
      const bound = await read("read"); check();
      if (message.mode === "read" || bound.connection) { finish(bound.connection); return; }
      const directory = await molisWorkRequest<{ connections: Array<ConnectorConnectionView | { project_id: string }> }>(
        "/api/settings/connectors/connections?service_id=" + encodeURIComponent(bound.service_id), { scope, signal: controller.signal });
      check();
      const accounts = directory.connections.filter((connection): connection is ConnectorConnectionView => !("project_id" in connection));
      if (!accounts.length) { finish(null, undefined, true); return; }
      // In the workbench's own window, so that nothing out there lies over the accounts when a side view asks.
      const { page, x, y } = outerWindow(), view = page.defaultView!;
      popup = page.createElement("dialog"); popup.className = "mw-dialog mw-dialog--form"; popup.setAttribute("aria-label", uiText.text("common.connection-slot.choose-account-connection"));
      const area = document.createElement("div"); area.className = "mw-dialog__body"; area.style.cssText = "display:grid;gap:8px;overflow:auto"; popup.append(area);
      popup.addEventListener("cancel", event => { event.preventDefault(); finish(null); });
      const authLabel = (method: string) => method === "oauth" ? uiText.text("common.connection-slot.auth-oauth")
        : method === "api_key" ? uiText.text("common.connection-slot.auth-api-key")
        : method === "token" ? uiText.text("common.connection-slot.auth-token") : uiText.text("common.connection-slot.auth-other");
      for (const account of accounts) {
        const button = document.createElement("button"); button.type = "button"; button.className = "mw-btn mw-btn--ghost";
        const stateText = account.state === "connected" ? uiText.text("common.connection-slot.available")
          : account.state === "reauth_required" ? uiText.text("common.connection-slot.reauthorization-required") : uiText.text("common.connection-slot.disconnected");
        button.textContent = (account.account_label || account.display_name) + " · " + authLabel(account.auth_method) + " · " + stateText;
        button.disabled = account.state !== "connected";
        button.style.cssText = "max-width:100%;white-space:normal;text-align:left";
        button.addEventListener("click", () => {
          try { check(); } catch { return; }
          for (const control of area.querySelectorAll("button")) control.disabled = true;
          void (async () => { check(); const selected = await read("bind", account.connection_id); check(); finish(selected.connection); })()
            .catch(error => { if (current === request && !settled) finish(null, error instanceof Error ? error.message : String(error)); });
        }); area.append(button);
      }
      const back = document.createElement("button"); back.type = "button"; back.className = "mw-btn"; back.textContent = uiText.text("common.control.cancel"); back.addEventListener("click", () => finish(null)); area.append(back);
      popup.style.cssText = "max-height:min(400px,80vh);max-width:min(440px,90vw)";
      const box = frame.getBoundingClientRect(), anchor = message.box;
      if (anchor && Object.values(anchor).every(Number.isFinite)) popup.style.cssText += ";position:fixed;inset:auto;margin:0;translate:none;transform:none;width:min(440px,90vw)";
      check(); page.body.append(popup); popup.showModal();
      if (anchor && Object.values(anchor).every(Number.isFinite)) {
        const bounds = popup.getBoundingClientRect();
        popup.style.left = Math.max(8, Math.min(view.innerWidth - bounds.width - 8, x + box.left + anchor.x)) + "px";
        popup.style.top = Math.max(8, Math.min(view.innerHeight - bounds.height - 8, y + box.top + anchor.y + anchor.height)) + "px";
      }
    } catch (error) { if (current === request && !settled) finish(null, error instanceof Error ? error.message : String(error)); }
  };
  return Object.assign(receive, { cancel, project });
}
