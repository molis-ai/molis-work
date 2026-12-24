/**
 * Return trips (specs/draft-and-return/spec.md §2): where the person went into the settings from, what the settings had to make true,
 * and what goes back. The pure functions here run with no DOM library (imported by unit tests through the package entry); the outer
 * document's `settings-return` owner (`createSettingsReturn`) is tree-shaken away when only the pure helpers are used.
 */
import { objectLinkAt, WORK_SURFACE } from "@molis-ai/molis-work-contracts/platform/object-link";
import { UI_RETURN_CARRY_LIMITS as CARRY, type UiTextTool } from "@molis-ai/molis-work-contracts/platform/ui";
import { motionCurve, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";

export const RETURN_TRIP_RULES = {
  keys: { trips: "molis-work:return-trips", window: "molis-work:return-window", handoff: "molis-work:return-window-handoff" },
  openMs: 24 * 60 * 60 * 1000, settledMs: 60 * 60 * 1000, perProject: 8, handoffMs: 10 * 1000,
  surface: WORK_SURFACE, step: /* @__PURE__ */ new RegExp(`^[A-Za-z0-9._:-]{1,${CARRY.step}}$`, "u"), id: /^[A-Za-z0-9-]{1,64}$/u,
  service: /^[a-z0-9][a-z0-9._-]{0,127}$/u, slot: /^[a-z][a-z0-9-]{0,63}$/u, record: /^[A-Za-z0-9._:-]{1,200}$/u,
  draftKey: CARRY.draft_key, objectId: CARRY.object_id, objectKind: CARRY.object_kind, text: 300, cover: 2000,
} as const;

/** A string the pattern matches (the patterns are anchored and have no global flag, so `test` keeps no state). */
const fits = (value: unknown, pattern: RegExp): value is string => typeof value === "string" && pattern.test(value);

export type ReturnPlace = { pane: string; surface: string };
export type ReturnFrom =
  | { kind: "page"; mount: string; scope: string; plugin: string; surface: string; place: ReturnPlace | null }
  | { kind: "assistant"; work_id: string }
  | { kind: "under-cover"; place?: ReturnPlace | null };
export type ReturnNeed = { kind: "model" } | { kind: "connection"; service_id: string; slot?: { slot_id: string; record_key?: string } }
  | { kind: "setup"; authorization_id: string } | { kind: "none" };
export type ReturnCarry = { draft_key?: string; step?: string; object?: { kind: string; id: string } };
export type ReturnStatus = "ready" | "not_ready";
/** `met_at_open` is null until the need is read back once after the trip opened (a save before that is not taken as already met). */
export interface ReturnTrip {
  v: 1; id: string; window: string; project: string; from: ReturnFrom; claim: boolean; need: ReturnNeed; met_at_open: boolean | null;
  carry?: ReturnCarry; cover: string; opened_at: number; expires_at: number; outcome?: { status: ReturnStatus; at: number };
}
export type ReturnClaimAnswer = { status: ReturnStatus; carry: ReturnCarry } | { open: string } | null;
export interface ReturnStorage { getItem(key: string): string | null; setItem(key: string, value: string): void; removeItem(key: string): void }

/**
 * A plain object of exactly the shape `"name name? …"`: every key is one of the names, and each name without `?` is there. A pane
 * document's objects come from another realm, so the test is the object's tag, never its prototype.
 */
export function returnRecord(value: unknown, shape: string): Record<string, unknown> | null {
  if (Object.prototype.toString.call(value) !== "[object Object]") return null;
  const names = shape.split(" "), keys = Object.keys(value as object);
  return keys.every(key => names.includes(key) || names.includes(key + "?")) && names.every(name => name.endsWith("?") || keys.includes(name))
    ? value as Record<string, unknown> : null;
}

const kindOf = (value: unknown): unknown => value && typeof value === "object" ? (value as { kind?: unknown }).kind : undefined;

/** Non-empty text of at most `max` characters (code points, as the contract counts them) with no control characters. */
export function returnText(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length > 0 && [...value].length <= max && !/[\u0000-\u001f\u007f-\u009f]/u.test(value);
}

/** The carry exactly as `UiReturnCarry` has it (missing is empty); a name more, a value too long or of other characters, is null. */
export function returnCarry(value: unknown): ReturnCarry | null {
  if (value === undefined) return {};
  const carry = returnRecord(value, "draft_key? step? object?");
  if (!carry) return null;
  const out: ReturnCarry = {};
  if (carry.draft_key !== undefined) { if (!returnText(carry.draft_key, RETURN_TRIP_RULES.draftKey)) return null; out.draft_key = carry.draft_key; }
  if (carry.step !== undefined) { if (!fits(carry.step, RETURN_TRIP_RULES.step)) return null; out.step = carry.step; }
  if (carry.object !== undefined) {
    const object = returnRecord(carry.object, "kind id");
    if (!object || !returnText(object.kind, RETURN_TRIP_RULES.objectKind) || !returnText(object.id, RETURN_TRIP_RULES.objectId)) return null;
    out.object = { kind: object.kind, id: object.id };
  }
  return out;
}

/** A page's `return-go` over its port: an id, the need (a text model only) and the carry. Any other name refuses the whole message. */
export function returnGo(message: unknown): { id: number; need: { kind: "model" }; carry: ReturnCarry } | null {
  const go = returnRecord(message, "type id need carry?");
  if (!go || go.type !== "return-go" || !Number.isSafeInteger(go.id) || (go.id as number) <= 0) return null;
  const need = returnRecord(go.need, "kind"), carry = returnCarry(go.carry);
  return need?.kind === "model" && carry ? { id: go.id as number, need: { kind: "model" }, carry } : null;
}

/** A place as the shell computed it: a pane id and the surface the page is on. */
export function returnPlace(value: unknown): ReturnPlace | null | undefined {
  if (value === null) return null;
  const place = returnRecord(value, "pane surface");
  return place && returnText(place.pane, 100) && fits(place.surface, RETURN_TRIP_RULES.surface)
    ? { pane: place.pane, surface: place.surface } : undefined;
}

/** Where a trip came from, as the shell wrote it. */
export function returnFrom(value: unknown): ReturnFrom | null {
  const kind = kindOf(value);
  if (kind === "page") {
    const from = returnRecord(value, "kind mount scope plugin surface place");
    const place = returnPlace(from?.place);
    if (!from || place === undefined || !fits(from.mount, RETURN_TRIP_RULES.id)
      || !returnText(from.scope, RETURN_TRIP_RULES.text) || !returnText(from.plugin, RETURN_TRIP_RULES.text)
      || !fits(from.surface, RETURN_TRIP_RULES.surface) || place && place.surface !== from.surface) return null;
    return { kind, mount: from.mount, scope: from.scope, plugin: from.plugin, surface: from.surface, place };
  }
  if (kind === "assistant") {
    const from = returnRecord(value, "kind work_id");
    return from && returnText(from.work_id, 200) ? { kind, work_id: from.work_id } : null;
  }
  if (kind === "under-cover") {
    const from = returnRecord(value, "kind place?");
    const place = from?.place === undefined ? null : returnPlace(from.place);
    return from && place !== undefined ? { kind, place } : null;
  }
  return null;
}

/** What the settings had to make true, from the closed set (§2.1). */
export function returnNeed(value: unknown): ReturnNeed | null {
  const kind = kindOf(value);
  if (kind === "model" || kind === "none") return returnRecord(value, "kind?") ? { kind } : null;
  if (kind === "setup") {
    const need = returnRecord(value, "kind authorization_id");
    return need && fits(need.authorization_id, RETURN_TRIP_RULES.record) ? { kind, authorization_id: need.authorization_id } : null;
  }
  if (kind !== "connection") return null;
  const need = returnRecord(value, "kind service_id slot?");
  if (!need || !fits(need.service_id, RETURN_TRIP_RULES.service)) return null;
  if (need.slot === undefined) return { kind, service_id: need.service_id };
  const slot = returnRecord(need.slot, "slot_id record_key?");
  if (!slot || !fits(slot.slot_id, RETURN_TRIP_RULES.slot)
    || slot.record_key !== undefined && (!fits(slot.record_key, RETURN_TRIP_RULES.record))) return null;
  return { kind, service_id: need.service_id, slot: { slot_id: slot.slot_id, ...(slot.record_key === undefined ? {} : { record_key: slot.record_key as string }) } };
}

/** A stored trip exactly in its version-1 shape; anything else (another version, a name more, an address) is dropped whole. */
export function returnTrip(value: unknown): ReturnTrip | null {
  const trip = returnRecord(value, "v id window project from claim need met_at_open carry? cover opened_at expires_at outcome?");
  if (!trip || trip.v !== 1) return null;
  const from = returnFrom(trip.from), need = returnNeed(trip.need), carry = returnCarry(trip.carry);
  const outcome = trip.outcome === undefined ? undefined : returnRecord(trip.outcome, "status at");
  const id = RETURN_TRIP_RULES.id;
  if (!from || !need || !carry || outcome === null || outcome && (outcome.status !== "ready" && outcome.status !== "not_ready" || !Number.isFinite(outcome.at))
    || !fits(trip.id, id) || !fits(trip.window, id) || !returnText(trip.project, 200)
    || typeof trip.claim !== "boolean" || typeof trip.met_at_open !== "boolean" && trip.met_at_open !== null || typeof trip.cover !== "string" || trip.cover.length > RETURN_TRIP_RULES.cover
    || !Number.isFinite(trip.opened_at) || !Number.isFinite(trip.expires_at) || trip.claim && from.kind !== "page") return null;
  const out = { ...trip, from, need, carry } as ReturnTrip;
  if (!Object.keys(carry).length) delete out.carry;
  return out;
}

export interface ReturnPlaceRoot {
  closest(selector: string): { getAttribute(name: string): string | null } | null;
  readonly ownerDocument: { readonly defaultView: { readonly frameElement: { getAttribute(name: string): string | null } | null } | null } | null;
}

/** An object keeps its host-assigned tab id when it changes columns. A tool in
 * its own document cannot claim a place by drawing a pane or tab inside it. */
export function placeOf(root: ReturnPlaceRoot, surface: string): ReturnPlace | null {
  try { if (root.ownerDocument?.defaultView?.frameElement) return null; } catch { return null; }
  const pane = root.closest("[data-pane-tab]")?.getAttribute("data-pane-tab")
    ?? root.closest("[data-tab-pane]")?.getAttribute("data-tab-pane");
  return pane && returnText(pane, 100) && RETURN_TRIP_RULES.surface.test(surface) ? { pane, surface } : null;
}

/** Two places are the same place (both none, or the same pane and surface). */
export function samePlace(a: ReturnPlace | null | undefined, b: ReturnPlace | null | undefined): boolean {
  return !a || !b ? !a && !b : a.pane === b.pane && a.surface === b.surface;
}

/** The workbench's own object link for a surface (and an object on it); null when either does not pass (§2.3). */
export function returnLink(prefix: string, surface: string, objectId?: string): string | null {
  if (!RETURN_TRIP_RULES.surface.test(surface) || objectId !== undefined && !returnText(objectId, RETURN_TRIP_RULES.objectId)) return null;
  return objectLinkAt(prefix, objectId === undefined ? { surface } : { surface, id: objectId });
}

/** What an ordinary settings link asks for, from its address alone (§2.3): never `setup`, which only the platform gives. */
export function needOfAddress(href: string, origin: string, prefix: string): ReturnNeed {
  let url: URL;
  try { url = new URL(href, origin); } catch { return { kind: "none" }; }
  if (url.origin !== origin) return { kind: "none" };
  const path = (prefix && url.pathname.startsWith(prefix + "/") ? url.pathname.slice(prefix.length) : url.pathname).replace(/\/+$/u, "");
  if (path === "/settings/models") return { kind: "model" };
  const service = url.searchParams.get("connector") ?? "";
  if ((path === "/settings/connectors" || path === "/settings/connections") && RETURN_TRIP_RULES.service.test(service)) return { kind: "connection", service_id: service };
  return { kind: "none" };
}

/** A sign-in landing page: the boot address's `settingsPath` names the answer of an authorization (§2.2, a new window number at once). */
export function returnLanding(search: string, origin: string): boolean {
  const boot = new URLSearchParams(search);
  if (!boot.has("settingsPath")) return false;
  try { const asked = new URL(boot.get("settingsPath") || "/", origin).searchParams; return asked.has("setup"); }
  catch { return false; }
}

/**
 * This window's number at start (§2.2). The handoff a document leaves on `pagehide` is read and removed: when it names this window
 * and is fresh, this is the same tab reloaded and keeps its number; otherwise (a new tab, a copied or opener-opened one, a restored
 * one, a sign-in landing page) the window gets a new number and every trip in the copied storage is removed.
 */
export function startReturnWindow(storage: ReturnStorage, now: number, landing: boolean, newId: () => string): string {
  const keys = RETURN_TRIP_RULES.keys;
  let handoff: unknown = null, id: string | null = null;
  try { handoff = JSON.parse(storage.getItem(keys.handoff) || "null"); } catch { handoff = null; }
  try { storage.removeItem(keys.handoff); id = storage.getItem(keys.window); } catch { return newId(); }
  const left = returnRecord(handoff, "id at");
  const fresh = left && typeof left.at === "number" && now - left.at >= 0 && now - left.at <= RETURN_TRIP_RULES.handoffMs;
  if (!landing && id && fresh && left?.id === id && RETURN_TRIP_RULES.id.test(id)) return id;
  const next = newId();
  try { storage.setItem(keys.window, next); storage.removeItem(keys.trips); } catch { /* No storage: the window keeps no trips. */ }
  return next;
}

/** The mark a document leaves when it is hidden, so the document after it (a reload) knows it is the same tab. */
export function leaveReturnWindow(storage: ReturnStorage, id: string, now: number): void {
  try { storage.setItem(RETURN_TRIP_RULES.keys.handoff, JSON.stringify({ id, at: now })); } catch { /* No storage, no trips to keep. */ }
}

function readAll(storage: ReturnStorage): Record<string, unknown> {
  try { const all: unknown = JSON.parse(storage.getItem(RETURN_TRIP_RULES.keys.trips) || "null"); return Object.prototype.toString.call(all) === "[object Object]" ? all as Record<string, unknown> : {}; }
  catch { return {}; }
}

/** The trips of this window in this project, read from storage each time (another document of the tab may have changed them). */
export function readReturnTrips(storage: ReturnStorage, window: string, project: string): ReturnTrip[] {
  const list = readAll(storage)[project];
  return Array.isArray(list) ? list.map(returnTrip).filter((trip): trip is ReturnTrip => Boolean(trip && trip.window === window && trip.project === project)) : [];
}

/** Writes this window's trips of a project; other windows' trips and other projects' entries are left as they are, an entry of no trip's shape is dropped. */
export function writeReturnTrips(storage: ReturnStorage, window: string, project: string, trips: ReturnTrip[]): void {
  const all = readAll(storage);
  const others = Array.isArray(all[project]) ? (all[project] as unknown[]).filter(entry => { const trip = returnTrip(entry); return trip !== null && trip.window !== window; }) : [];
  const next = [...others, ...trips];
  if (next.length) all[project] = next; else delete all[project];
  try { if (Object.keys(all).length) storage.setItem(RETURN_TRIP_RULES.keys.trips, JSON.stringify(all)); else storage.removeItem(RETURN_TRIP_RULES.keys.trips); }
  catch { /* No storage: the trip lasts as long as this document. */ }
}

/** The key two trips share when they come from the same place (a second trip from there replaces the first). */
export function returnSource(from: ReturnFrom): string {
  if (from.kind === "page") return ["page", from.scope, from.surface, from.place?.pane ?? ""].join("\n");
  if (from.kind === "assistant") return "assistant\n" + from.work_id;
  return "under-cover\n" + (from.place?.pane ?? "") + "\n" + (from.place?.surface ?? "");
}

/** A claim's origin matches the trip's source (installation scope, surface and place); an empty place matches only a trip with none. */
export function returnMatches(trip: ReturnTrip, origin: unknown): boolean {
  const asked = returnRecord(origin, "scope surface place");
  const place = returnPlace(asked?.place);
  return Boolean(asked && place !== undefined && trip.claim && trip.from.kind === "page" && trip.from.scope === asked.scope
    && trip.from.surface === asked.surface && samePlace(trip.from.place, place));
}

const byGo = (trip: ReturnTrip) => trip.claim && trip.need.kind === "model";

export interface ReturnOwnerEnv {
  storage: ReturnStorage; window: string; project: string;
  now(): number; newId(): string;
  setTimer(run: () => void, ms: number): unknown; clearTimer(handle: unknown): void;
  read(need: ReturnNeed): Promise<boolean>;
  holds(place: ReturnPlace): boolean | undefined;
  settled(id: string, status: ReturnStatus | "ended"): void;
  changed(): void;
}

/**
 * The one writer of the return trips (§2.2–§2.5). Every operation reads the trips from storage, so a document that came back from
 * the back/forward cache, or another document of the same tab, never acts on a stale copy; each trip has its expiry timer.
 */
export function createReturnOwner(env: ReturnOwnerEnv) {
  const timers = new Map<string, unknown>();
  const list = () => readReturnTrips(env.storage, env.window, env.project);
  const find = (id: string) => list().find(trip => trip.id === id) ?? null;
  const arm = (trips: ReturnTrip[]) => {
    for (const handle of timers.values()) env.clearTimer(handle);
    timers.clear();
    for (const trip of trips) timers.set(trip.id, env.setTimer(() => {
      const current = find(trip.id);
      if (current && current.expires_at <= env.now()) drop(trip.id, true); else arm(list());
    }, Math.max(0, trip.expires_at - env.now())));
  };
  const write = (trips: ReturnTrip[]) => { writeReturnTrips(env.storage, env.window, env.project, trips); arm(trips); env.changed(); };
  const update = (id: string, change: (trip: ReturnTrip) => ReturnTrip) => {
    const trips = list(), at = trips.findIndex(trip => trip.id === id);
    if (at < 0) return null;
    const next = change(trips[at] as ReturnTrip);
    trips[at] = next; write(trips);
    return next;
  };
  const drop = (id: string, announce: boolean) => {
    const trips = list(), trip = trips.find(entry => entry.id === id);
    if (!trip) return null;
    write(trips.filter(entry => entry.id !== id));
    if (announce && trip.claim) env.settled(id, "ended");
    return trip;
  };
  const met = (need: ReturnNeed) => need.kind === "none" ? Promise.resolve(false) : env.read(need).then(Boolean, () => false);
  const open = (input: { id?: string; from: unknown; need: unknown; carry?: unknown; claim: boolean; cover: string }): ReturnTrip | null => {
    const now = env.now();
    const trip = returnTrip({ v: 1, id: input.id ?? env.newId(), window: env.window, project: env.project, from: input.from, claim: input.claim,
      need: input.need, met_at_open: null, ...(input.carry === undefined ? {} : { carry: input.carry }), cover: input.cover, opened_at: now, expires_at: now + RETURN_TRIP_RULES.openMs });
    if (!trip) return null;
    const source = returnSource(trip.from), before = list();
    const kept = before.filter(entry => entry.id !== trip.id && returnSource(entry.from) !== source);
    const gone = before.filter(entry => !kept.includes(entry));
    kept.push(trip);
    if (kept.length > RETURN_TRIP_RULES.perProject) gone.push(...kept.splice(0, kept.length - RETURN_TRIP_RULES.perProject));
    write(kept);
    for (const entry of gone) if (entry.claim) env.settled(entry.id, "ended");
    void met(trip.need).then(yes => { if (find(trip.id)?.met_at_open === null) update(trip.id, entry => ({ ...entry, met_at_open: yes })); });
    return trip;
  };
  const settle = (id: string, status: ReturnStatus) => {
    const trip = find(id);
    if (!trip || trip.outcome) return null;
    if (!trip.claim) return drop(id, false);
    const now = env.now();
    update(id, entry => ({ ...entry, outcome: { status, at: now }, expires_at: now + RETURN_TRIP_RULES.settledMs }));
    env.settled(id, status);
    const place = trip.from.kind === "page" ? trip.from.place : null;
    if (find(id) && (!byGo(trip) || (place ? env.holds(place) : false) === false)) drop(id, true);
    return trip;
  };
  const check = async (id: string): Promise<ReturnStatus | null> => {
    const trip = find(id);
    if (!trip || trip.outcome) return null;
    const status: ReturnStatus = await met(trip.need) ? "ready" : "not_ready";
    return settle(id, status) ? status : null;
  };
  const claim = (detail: unknown): ReturnClaimAnswer => {
    const ask = returnRecord(detail, "return_id? origin? drop? answer?");
    if (!ask) return null;
    const trips = list(), named = typeof ask.return_id === "string";
    const matching = (named ? trips.filter(trip => trip.id === ask.return_id) : trips.filter(trip => byGo(trip) && trip.from.kind === "page" && trip.from.place))
      .filter(trip => returnMatches(trip, ask.origin));
    if (ask.drop === true) { if (named && matching[0]) drop(matching[0].id, false); return null; }
    const done = matching.find(trip => trip.outcome);
    if (done?.outcome) { drop(done.id, false); return { status: done.outcome.status, carry: done.carry ?? {} }; }
    const waiting = matching.find(trip => !trip.outcome);
    return waiting ? { open: waiting.id } : null;
  };
  const boot = async (cover: string | null) => {
    arm(list());
    await Promise.all(list().filter(trip => !trip.outcome && trip.cover.split(" ")[0] !== cover)
      .map(async trip => { if (await met(trip.need)) settle(trip.id, "ready"); else drop(trip.id, true); }));
    for (const trip of list()) if (trip.outcome) env.settled(trip.id, trip.outcome.status);
  };
  const current = (cover: string | null) => list().filter(trip => !trip.outcome && Boolean(cover) && trip.cover.split(" ")[0] === cover).at(-1) ?? null;
  return { open, settle, check, claim, boot, current, find, list, met, drop, reload: () => arm(list()) };
}

/** The parts of the tab workspace (browser/shell/tab-workspace.ts) the owner uses; every one may be missing. */
export interface SettingsReturnWorkspace {
  exclusive?(): string | null;
  coverPlace?(kind: string | null): string | null | undefined;
  pluginTitle?(surface: string): string | undefined;
  closeCover?(): boolean;
  setExclusive?(kind: string | null): void;
  returnToTab?(id: string, surface: string): boolean;
  shownPlugin?(): string | null | undefined;
  state?(): { focusedPaneId?: string } | null | undefined;
  openItem?(surface: string, id: string): void;
  openPlugin?(surface: string): void;
}

export interface SettingsReturnHost {
  projectId: string;
  prefix: string;
  tabWorkspace(): SettingsReturnWorkspace | null | undefined;
  showToast?(text: string): void;
  setDirectory?(name: string, push: boolean, focus: boolean): void;
}

export interface SettingsReturn {
  open(detail: unknown, cover: string, wasOpen: boolean): void;
  refuse(id: unknown): void;
  link(anchor: Element, href: string, cover: string, wasOpen: boolean): void;
  saved(kind: ReturnNeed["kind"], known?: boolean): Promise<void>;
  start(): void;
  paint(): void;
}

type Detail = Record<string, unknown> & { answer?: unknown };
const detailOf = (event: Event): Detail | null => {
  const detail = (event as CustomEvent<unknown>).detail;
  return detail && typeof detail === "object" ? detail as Detail : null;
};
const announceReturn = (id: string, status: ReturnStatus | "ended" | "refused") => document.dispatchEvent(new CustomEvent("molis-work:return-settled", { detail: { return_id: id, status } }));
const refuseReturn = (id: unknown) => { if (typeof id === "string" && id.length <= 64) announceReturn(id, "refused"); };
const IDLE_RETURN: SettingsReturn = { open: detail => refuseReturn((detail as Detail | null)?.return_id), refuse: refuseReturn, link() {}, saved: async () => {}, start() {}, paint() {} };

function sessionStore(): Storage | null {
  try { return sessionStorage; } catch { return null; }
}

async function readNeed(need: ReturnNeed, fallback: string): Promise<boolean> {
  type Read = { health?: { status?: string }[]; managed?: { active_track?: string }; default_ready?: boolean; connections?: { state?: string }[]; status?: string };
  const path = need.kind === "model" ? "/api/settings/models" : need.kind === "connection" ? "/api/settings/connectors/connections?service_id=" + encodeURIComponent(need.service_id)
    : need.kind === "setup" ? "/api/settings/connectors/authorizations/" + encodeURIComponent(need.authorization_id) : "";
  if (!path) return false;
  const read = await molisWorkRequest<Read>(path, { fallback });
  // While platform credits are on, a service of the person's own is not what a call that names no model uses: only the default counts.
  if (need.kind === "model" && read.managed?.active_track === "managed") return read.default_ready === true;
  return need.kind === "model" ? (read.health || []).some(entry => entry?.status === "ready")
    : need.kind === "connection" ? (read.connections || []).some(row => row?.state === "connected") : read?.status === "connected";
}

function layoutHolds(place: ReturnPlace): boolean | undefined {
  const detail: Detail = { pane: place.pane, surface: place.surface };
  document.dispatchEvent(new CustomEvent("molis-work:layout-holds", { detail }));
  return typeof detail.answer === "boolean" ? detail.answer : undefined;
}

const placeOfTrip = (trip: ReturnTrip) => trip.from.kind === "assistant" ? null : trip.from.place ?? null;
type BarState = "waiting" | "look" | "ready" | "gone";
const setText = (node: Element | null | undefined, text: string) => { if (node && node.textContent !== text) node.textContent = text; };

/** One control next to the workbench input. Keep the outgoing words during the slide, but end interaction immediately. */
function paintReturnBar(bar: HTMLElement, trip: ReturnTrip | null, name: string | null, ready: boolean) {
  if (!trip) { delete bar.dataset.settingsReturnBar; bar.inert = true; return; }
  const ui = (globalThis as unknown as { t: UiTextTool }).t;
  const place = placeOfTrip(trip);
  const state: BarState = place !== null && layoutHolds(place) === false ? "gone" : ready ? "ready" : trip.met_at_open || trip.need.kind === "none" ? "look" : "waiting";
  const back = bar.querySelector<HTMLButtonElement>("[data-return-bar-back]")!;
  const stay = bar.querySelector<HTMLButtonElement>("[data-return-bar-stay]")!;
  const label = state === "gone" ? ui.text("workbench.settings-return.close-settings")
    : name ? ui.text("workbench.settings-return.name", { name })
    : state === "waiting" ? ui.text("workbench.settings-return.go-back-now") : ui.text("workbench.settings-return.go-back");
  const hint = state === "gone" ? ui.text("workbench.settings-return.source-closed") : state === "ready" ? ui.text("workbench.settings-return.ready")
    : state === "look" ? ui.text("workbench.settings-return.back-instruction")
    : (trip.need.kind === "model" ? ui.text("workbench.settings-return.waiting-model") : ui.text("workbench.settings-return.waiting-connection"))
      + (trip.carry?.draft_key ? ui.text("workbench.settings-return.what-wrote-kept") : "");
  const cancel = state === "waiting" ? ui.text("workbench.settings-return.cancel-auto") : ui.text("workbench.settings-return.stay");
  bar.dataset.settingsReturnBar = trip.id;
  bar.dataset.returnBarState = state;
  back.querySelector("use")?.setAttribute("href", state === "gone" ? "#icon-x" : "#icon-back");
  back.setAttribute("aria-label", label);
  back.setAttribute("aria-description", hint);
  back.dataset.returnShort = state === "gone" ? label : ui.text("workbench.settings-return.go-back");
  back.dataset.craftTip = label + " · " + hint;
  setText(back.querySelector("[data-slot=button-label]"), label);
  stay.hidden = state === "gone";
  stay.setAttribute("aria-label", cancel);
  setText(stay.querySelector(".mw-sr-only"), cancel);
  bar.inert = false;
  setText(bar.querySelector("[data-return-bar-body]"), hint);
}

/** Lay out the row once. Only the two backgrounds stretch; the text, caret and keys keep their own shape. */
function slideReturn(bar: HTMLElement, change: () => void) {
  const slot = bar.parentElement;
  const dock = slot?.querySelector<HTMLElement>("[data-assistant-island]");
  const input = dock?.querySelector<HTMLElement>(".work-line-paper");
  const chip = bar.querySelector<HTMLElement>(".mw-return-bar__paper");
  if (!slot || !dock || !input || !chip || document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches) {
    change();
    return;
  }
  const moving = slot.querySelectorAll<HTMLElement>("[data-work-state], .assistant-composer .mw-composer__text, [data-work-keys]");
  const from = input.getBoundingClientRect().width, shown = chip.getBoundingClientRect().width;
  const left = Array.from(moving, node => node.getBoundingClientRect().left);
  const timing = { id: "settings-return", duration: motionDuration(), easing: motionCurve() };
  change();
  for (const node of [bar, chip, dock, input, ...Array.from(moving)]) {
    for (const animation of node.getAnimations()) if (animation.id === timing.id) animation.cancel();
  }
  const to = input.getBoundingClientRect().width, width = bar.getBoundingClientRect().width;
  if (!from || !to || !width) return;
  const shift = Array.from(moving, (node, i) => left[i] - node.getBoundingClientRect().left);
  const { backgroundColor, boxShadow } = getComputedStyle(dock);
  if (bar.inert) bar.animate([{ visibility: "visible" }, { visibility: "visible" }], timing);
  chip.animate([{ transform: `scaleX(${shown / width})` }, { transform: `scaleX(${bar.inert ? 0 : 1})` }], timing);
  dock.animate({ backgroundColor: ["transparent", "transparent"], boxShadow: ["none", "none"] }, timing);
  input.animate([{ backgroundColor, boxShadow, transform: `scaleX(${from / to})` }, { backgroundColor, boxShadow, transform: "none" }], timing);
  moving.forEach((node, i) => {
    const x = shift[i];
    if (Math.abs(x) < .5) return;
    const crop = node.matches(".mw-composer__text") && x > 0;
    node.animate([
      { translate: x + "px", ...(crop ? { clipPath: `inset(0 ${x}px 0 0)` } : {}) },
      { translate: "none", ...(crop ? { clipPath: "inset(0)" } : {}) },
    ], timing);
  });
}

function toastReturnOutcome(host: SettingsReturnHost, trip: ReturnTrip, landed: "here" | "gone", status: ReturnStatus, name: string | null): void {
  const ui = (globalThis as unknown as { t: UiTextTool }).t;
  if (landed === "gone") { host.showToast?.(ui.text("workbench.settings-return.source-closed")); return; }
  if (status !== "ready" || trip.need.kind === "none") return;
  const model = trip.need.kind === "model";
  host.showToast?.(model
    ? (name ? ui.text("workbench.settings-return.model-connected-back-name", { name }) : ui.text("workbench.settings-return.model-ready"))
    : (name ? ui.text("workbench.settings-return.connected-back-name", { name }) : ui.text("workbench.settings-return.connected")));
}

/** The `settings-return` owner (specs/draft-and-return/spec.md §2.2): this window's return trips, in the outer document only. */
export function createSettingsReturn(host: SettingsReturnHost): SettingsReturn {
  const project = host.projectId || "", prefix = host.prefix || "";
  if (!project || window.top !== window) return IDLE_RETURN;
  const storage = sessionStore();
  if (!storage) return IDLE_RETURN;
  const ui = (globalThis as unknown as { t: UiTextTool }).t;
  const windowId = startReturnWindow(storage, Date.now(), returnLanding(location.search, location.origin), () => crypto.randomUUID());
  const workspace = () => host.tabWorkspace() || null;
  const coverKind = () => workspace()?.exclusive?.() || null;
  const fallback = ui.text("workbench.settings-return.try-again");
  const ready = new Set<string>();
  const owner = createReturnOwner({
    storage, window: windowId, project, now: () => Date.now(), newId: () => crypto.randomUUID(),
    setTimer: (run, ms) => setTimeout(run, ms), clearTimer: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
    read: need => readNeed(need, fallback), holds: layoutHolds,
    settled: (id, status) => { ready.delete(id); announceReturn(id, status); },
    changed: () => paint(),
  });
  const nameOf = (trip: ReturnTrip) => {
    if (trip.from.kind === "assistant") return ui.text("workbench.settings-return.assistant");
    const place = placeOfTrip(trip);
    return (place && workspace()?.pluginTitle?.(place.surface)) || null;
  };
  const sectionOf = (trip: ReturnTrip) => trip.cover.split(" ")[1] || "";
  const shownSection = () => (workspace()?.coverPlace?.(coverKind()) || "").split(" ")[0];
  let closing = false, started = false;
  const closeSettings = () => {
    closing = true;
    try { if (!workspace()?.closeCover?.()) { host.setDirectory?.("root", true, false); workspace()?.setExclusive?.(null); } }
    finally { closing = false; }
  };
  const travel = (trip: ReturnTrip): "here" | "gone" => {
    if (coverKind()) closeSettings();
    if (trip.from.kind === "assistant") { document.dispatchEvent(new CustomEvent("molis:assistant-open", { detail: { work_id: trip.from.work_id } })); return "here"; }
    const place = placeOfTrip(trip);
    if (!place) return "here";
    const tabs = workspace();
    if (tabs?.returnToTab?.(place.pane, place.surface)) return "here";
    if (tabs?.shownPlugin?.() === place.surface && tabs?.state?.()?.focusedPaneId === place.pane) return "here";
    const object = trip.carry?.object?.id;
    if (!returnLink(prefix, place.surface, object) || (layoutHolds(place) === false && !object)) return "gone";
    if (object) tabs?.openItem?.(place.surface, object); else tabs?.openPlugin?.(place.surface);
    return "here";
  };
  const back = async (trip: ReturnTrip | null, met?: boolean) => {
    if (!trip || trip.outcome) return;
    const status: ReturnStatus = met === true || await owner.met(trip.need) ? "ready" : "not_ready";
    if (owner.current(coverKind())?.id !== trip.id) return;
    const landed = travel(trip);
    owner.settle(trip.id, status);
    toastReturnOutcome(host, trip, landed, status, nameOf(trip));
  };
  const bar = document.querySelector<HTMLElement>("[data-work-line-slot] [data-return-bar]");
  function paint() {
    if (!bar) return;
    const trip = owner.current(coverKind());
    const update = () => paintReturnBar(bar, trip, trip && nameOf(trip), Boolean(trip && ready.has(trip.id)));
    if (trip ? bar.inert : !bar.inert) slideReturn(bar, update); else update();
    document.body.toggleAttribute("data-settings-has-return", !!trip && bar.dataset.returnBarState !== "gone");
  }
  bar?.querySelector("[data-return-bar-back]")?.addEventListener("click", () => {
    const trip = owner.current(coverKind());
    if (trip && trip.id === bar.dataset.settingsReturnBar) void back(trip);
  });
  bar?.querySelector("[data-return-bar-stay]")?.addEventListener("click", () => {
    const trip = owner.current(coverKind());
    if (!trip || trip.id !== bar.dataset.settingsReturnBar) return;
    ready.delete(trip.id); owner.drop(trip.id, true);
    const line = bar.closest("[data-work-line-slot]");
    const state = line?.querySelector<HTMLButtonElement>("[data-work-state]");
    (state?.checkVisibility() ? state : line?.querySelector<HTMLButtonElement>("[data-dialog-open]"))?.focus({ preventScroll: true });
  });
  const claim = (event: Event) => { const detail = detailOf(event); if (detail) detail.answer = owner.claim(detail); };
  document.addEventListener("molis-work:return-claim", claim);
  document.addEventListener("molis-work:place-changed", event => {
    const detail = detailOf(event), previous = detail?.previous && typeof detail.previous === "object" ? detail.previous as Detail : null;
    const cover = detail?.cover ?? null, before = previous?.cover ?? null;
    if (started && !closing && cover !== before) for (const trip of owner.list()) if (!trip.outcome && trip.cover.split(" ")[0] === before) void owner.check(trip.id);
    paint();
  });
  addEventListener("pagehide", event => {
    if (!event.persisted) document.removeEventListener("molis-work:return-claim", claim);
    leaveReturnWindow(storage, windowId, Date.now());
  });
  addEventListener("pageshow", event => {
    if (!event.persisted) return;
    try { storage.removeItem(RETURN_TRIP_RULES.keys.handoff); } catch { return; }
    owner.reload(); paint();
  });
  return {
    start() { if (started) return; started = true; void owner.boot(coverKind()).then(paint); },
    open(detail, cover, wasOpen) {
      const asked = detail && typeof detail === "object" ? detail as Detail : {};
      const id = typeof asked.return_id === "string" ? asked.return_id : null;
      if (wasOpen && !id) return;
      const from = returnFrom(asked.from) || { kind: "under-cover" as const, place: null };
      const need = returnNeed(asked.need) || needOfAddress(String(asked.href || ""), location.origin, prefix);
      const claim = id !== null && from.kind === "page";
      const opened = owner.open({ ...(id ? { id } : {}), from, need, claim, ...(claim ? { carry: asked.carry } : {}), cover });
      if (!opened && id) refuseReturn(id);
      paint();
    },
    refuse: refuseReturn,
    link(anchor, href, cover, wasOpen) {
      if (wasOpen) return;
      const surface = anchor.closest<HTMLElement>("[data-work-surface]")?.dataset.workSurface || "";
      owner.open({ from: { kind: "under-cover", place: placeOf(anchor, surface) }, need: needOfAddress(href, location.origin, prefix), claim: false, cover });
      paint();
    },
    async saved(kind, known) {
      const trip = owner.current(coverKind());
      if (!trip || trip.need.kind !== kind || !(known === true || await owner.met(trip.need))) return;
      const current = owner.current(coverKind());
      if (current?.id !== trip.id) return;
      if (!current.met_at_open && sectionOf(current) === shownSection()) await back(current, true);
      else { ready.add(trip.id); paint(); }
    },
    paint,
  };
}
