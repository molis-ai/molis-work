import { activeLocale, webSurfaceSession } from "@molis-ai/molis-work-host-base";
import type { HostHomeParts, HostPersonEntry } from "./project-host-ports.js";
import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { PROJECT_WORKSPACE_PROVIDER_ID, partitionPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { ActionError, LOCAL_PERSON_ACTOR_ID, READ_ONLY_EFFECTS, actionResultSubject, bindActionClient, narrowAllowedEffects, requireSynchronous, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionReference, type ActionSubject, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { PRESENTATION_FORM_KINDS } from "@molis-ai/molis-work-contracts/platform/presentation";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { homeBlocks } from "@molis-ai/molis-work-contracts/services/home-blocks";
import { SURFACES_PROVIDER_ID, homeLayoutActions, surfaceCompositionActions, type HomeLayoutSave, type HomeLayoutState, type HomeCardItem, type HomePiece, type HomePieceContent, type SurfaceBlockRequest, type SurfaceHomeEnable, type SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import type { HomeArrangeAsk, HomeDrawAsk, HomeFiguresAnswer, HomeLayoutAnswer, HomeOffersAnswer, SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";
import { canonicalJsonText, isRecord, sameActionReference, actionReferenceOf } from "@molis-ai/molis-work-plugin-sdk";
import { createHomeLayouts, HOME_PIECE_MAX_BYTES, startSurfaceRead } from "@molis-ai/molis-work-service-surfaces";
import type { AssetBlobRecord } from "@molis-ai/molis-work-storage";
import { portableConfigProblem } from "@molis-ai/molis-work-sync-journal";
import { HOME_PROVIDER_ID } from "./home-actions.js";
import { createHomeEventReader, homeEventActions, homeEventWindow, type HomeEventOpenInput } from "./home-actions.js";
import { hasPackage } from "./installed-release.js";
import { assertStageInstallation, sameInstalledRelease } from "./installed-stage-identity.js";
import type { LocalHost } from "./local-host.js";
import { invokeLocalWebCatalogAction } from "./local-web-actions.js";
import { pluginControlActions } from "./plugin-install-actions.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import type { pluginRouteControl } from "./plugin-actions-client.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { UNSTARTED_GENERATION, type HomeDirectoryEntry, type SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import {
  assertHomeDisplayReader, grantSurfaceFigureText, grantSurfaceHomeText, grantSurfaceRowText, homeObjectClick,
  openHomeObject, openProvedHomeObject, ownerReader, projectHomeDisplay, projectHomePeek, stageNavigation,
  type HomeReadSample, type SurfaceTextScope,
} from "./surface-home-display.js";
import type { SurfaceSlotRecord } from "./surface-installation.js";
import {
  attentionPositionGuard, correctSurfacePosition, isPlacementKind, positionCorrection,
  positionOfferIntent, positionRecovery, takePositionOffer, withPositionOfferWindow, type OfferWindow,
} from "./surface-position-offers.js";
import { composeSurface, displayValues, preparePositionPlacement, projectSurfaceContext, slotOperation, surfaceSlotLabels, type RetainedSlotControls, type SlotPreparation, type SurfaceProjectContext } from "./surface-project-read.js";
import { createHomeAssist, draftHomeAction, homePageActions } from "./surface-home-assist.js";
import { HOME_PICTURE_PATH, homePicture, keepHomePicture, readHomePictureBody, sendHomePicture } from "./surface-home-pictures.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { projectRoutePrefix, type ProjectRequestContext } from "./web-project-context.js";

// --- Recent events read ---

type Recent = NonNullable<SurfaceHomeDisplay["recent"]>;
const recentOwnerOf = (view: ActionView, project: string) => ({
  owner: view.provider.plugin_id ?? view.provider.provider_id,
  partition: view.provider.plugin_id ? view.provider.project_id ?? null : project,
});
const systemRecentOwners = new WeakMap<MolisWorkProjectRuntime, { current(): boolean }>();
const recentSourceKey = (provider: string | undefined, action: string) => JSON.stringify([provider, action]);

/** Read only the requested installation or system provider on refresh. A page's late answers survive its first display budget. */
export async function readSurfaceRecent(client: ActionClient, caller: ActionCallContext, home: string, runtime: MolisWorkProjectRuntime, signal: AbortSignal,
  selection: { recent_reader?: string; slice?: string; slice_partition?: string | null }): Promise<{ recent: Recent; owners: Iterable<ReturnType<typeof recentOwnerOf>> }> {
  const session = webSurfaceSession(), window = homeEventWindow(new Date());
  const budget = startSurfaceRead(signal, session ? "home" : "bounded");
  const systemOwner = systemRecentOwners.get(runtime) ?? { current: () => runtime.store.db.open };
  systemRecentOwners.set(runtime, systemOwner);
  const pages = pluginPagesFor(home);
  const owners = new Map<string, ReturnType<typeof recentOwnerOf>>(), issues: Recent["issues"] = [];
  try {
    const collect = createHomeEventReader(client, undefined, undefined, {
      select(view) {
        const owner = recentOwnerOf(view, runtime.project_id);
        if (selection.slice && (selection.slice !== owner.owner || selection.slice_partition !== owner.partition)) return false;
        owners.set(recentSourceKey(view.provider.provider_id, view.capability_id), owner);
        return true;
      },
      issue(view, message) { issues.push({ ...recentOwnerOf(view, runtime.project_id), message }); },
      slice(view, input, read) {
        const owner = recentOwnerOf(view, runtime.project_id);
        const plugin = view.provider.plugin_id;
        const live = plugin ? pages.refreshOwner(plugin, owner.partition) : undefined;
        const reader = !plugin && view.provider.kind === "system" ? selection.recent_reader : undefined;
        if (!session || !live && !reader) return budget.wait(read(budget.signal));
        const source = JSON.stringify([caller.actor_id, caller.project_id, caller.locale, view.provider.provider_id, view.capability_id, reader]);
        const check = () => {
          signal.throwIfAborted();
          requireSynchronous(caller.assert_authority_current?.(actionReferenceOf(view), view.action.permissions));
        };
        const result = pages.events.slices.read(live?.owner ?? systemOwner, "home", session, source, JSON.stringify(input), check,
          () => read(AbortSignal.any(live ? [signal, session, live.owner.lifetime.signal] : [signal, session])), () => !budget.active,
          () => live ? pages.events.late(live.owner, "home", session, caller.project_id)
            : pages.events.lateSystemRecent(view.provider.provider_id, runtime.project_id, session, reader!), !!selection.slice);
        return budget.wait(result);
      },
    });
    const result = await collect(caller, window);
    const recent: Recent = {
      window, issues,
      events: result.events.filter(event => event.recent)
        .sort((a, b) => b.occurred_at.localeCompare(a.occurred_at) || a.id.localeCompare(b.id))
        .map(({ id, event_id, source, origin, title, summary, occurred_at, open }) => ({
          ...owners.get(recentSourceKey(source.provider_id, source.capability_id))!, id, event_id, source, origin, title, summary, occurred_at, open,
        })),
    };
    return { recent, owners: owners.values() };
  } finally { budget.dispose(); }
}

// --- Shared position HTTP helpers & Attention route ---

export function surfaceClick(input: unknown) {
  if (input === undefined) return null;
  if (!isRecord(input) || Object.keys(input).length !== 2 || typeof input.owner_plugin_id !== "string" || !isRecord(input.target))
    throw new ActionError("actions.input_invalid", "Invalid object action request", { text_key: "common.error.invalid" });
  return { owner: input.owner_plugin_id, target: input.target };
}

export function positionOfferScope(project: string, ...place: string[]) {
  return JSON.stringify([LOCAL_PERSON_ACTOR_ID, project, ...place]);
}

export function confirmPositionOffer(host: HostHomeParts, reference: LocalHostProjectReference, signal: AbortSignal,
  current: (() => void) | undefined, claimed: NonNullable<ReturnType<typeof takePositionOffer>>, response: ServerResponse) {
  const { window, confirm } = claimed;
  return host.surfaceOperation(reference, AbortSignal.any([signal, window.signal]), current, async context => {
    const receipt = await confirm(context);
    sendLocalWebJson(response, 200, receipt);
    return true;
  });
}

export async function withSurfaceResponse(request: IncomingMessage, response: ServerResponse, use: (signal: AbortSignal) => Promise<boolean | null>) {
  const controller = new AbortController();
  const stop = () => { if (!response.writableEnded) controller.abort(new ActionError("actions.cancelled", "Presentation request ended", { text_key: "common.error.cancelled" })); };
  response.once("close", stop);
  try {
    if (request.method !== "POST" || pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Position requires the workbench owner", { text_key: "common.error.forbidden" });
    if (response.destroyed || request.aborted) stop();
    controller.signal.throwIfAborted();
    if (!await use(controller.signal)) throw new ActionError("actions.unavailable", "Project not open", { text_key: "workbench.local.error.open-project" });
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally { response.off("close", stop); }
  return true;
}

const ATTENTION_PATH = "/api/host/surface-attention";
export function handleSurfaceAttentionHttp({ request, response, url, localHost, hostReference, options }: ProjectRequestContext) {
  if (url.pathname !== ATTENTION_PATH) return false;
  return withSurfaceResponse(request, response, async signal => {
    const body = await readLocalWebBody(request, 16_000);
    if (Object.keys(body).length > 1 || Object.keys(body).some(key => !["click", "count", "offer", "correct", "recovery"].includes(key))
      || body.count !== undefined && body.count !== true)
      throw new ActionError("actions.input_invalid", "Invalid attention request", { text_key: "common.error.invalid" });
    const click = surfaceClick(body.click), correction = positionCorrection(body.correct), intent = positionOfferIntent(body.offer), recovery = positionRecovery(body.recovery);
    const scope = positionOfferScope(hostReference.project_id, "attention");
    if (intent) {
      const claimed = takePositionOffer(scope, intent);
      if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
      try { return await confirmPositionOffer(localHost, hostReference, signal, undefined, claimed, response); }
      finally { claimed.window.close(); }
    }
    return withPositionOfferWindow(scope, click?.target.kind === "peek", window =>
      localHost.surfacePosition(hostReference, { slot: { kind: "attention" } }, projectRoutePrefix(options), signal, undefined, async position => {
        const value = correction ? await position.correct(correction) : click ? await position.open(click.owner, click.target, 0, window && { window })
          : body.count ? position.count() : await position.display(recovery);
        position.current();
        sendLocalWebJson(response, 200, value);
        return true;
      }, undefined, window));
  });
}

const HOME_CARD_PATH = "/api/host/surface-home/card";
/** The objects of a card the person kept on their home: looked at, placed and handed over there as they are anywhere else. Only what stands on that card can be asked about. */
export function handleHomeCardHttp({ request, response, url, localHost, hostReference, options }: ProjectRequestContext) {
  if (url.pathname !== HOME_CARD_PATH) return false;
  return withSurfaceResponse(request, response, async signal => {
    const body = await readLocalWebBody(request, 16_000), piece_id = url.searchParams.get("piece") ?? "";
    if (!options.project) throw new ActionError("actions.scope_mismatch", "Home requires a current project", { text_key: "workbench.local.error.open-project" });
    if (Object.keys(body).some(key => !["click", "offer", "expanded"].includes(key))) throw invalidHome();
    let piece: HomePiece | null = null;
    await localHost.surfaceHome(hostReference, { kind: "piece", piece_id }, projectRoutePrefix(options), signal, found => { piece = found as HomePiece | null; });
    const content = (piece as HomePiece | null)?.content, about = content?.kind === "card" ? content.items.flatMap(item => item.kind !== "action" && item.subject ? [item.subject] : []) : [];
    const subjects = [...new Map(about.map(subject => [JSON.stringify([subject.kind, subject.id]), subject])).values()];
    if (!subjects.length) throw homeCardChanged();
    const click = surfaceClick(body.click), intent = positionOfferIntent(body.offer), scope = positionOfferScope(hostReference.project_id, "home-card", piece_id);
    if (intent) {
      const claimed = takePositionOffer(scope, intent);
      if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
      try { return await confirmPositionOffer(localHost, hostReference, signal, undefined, claimed, response); }
      finally { claimed.window.close(); }
    }
    return withPositionOfferWindow(scope, click?.target.kind === "peek" || isPlacementKind(click?.target.kind), window =>
      localHost.surfacePosition(hostReference, { slot: { kind: "conversation" }, subjects, expanded: true }, projectRoutePrefix(options), signal, undefined, async position => {
        const value = click ? await position.open(click.owner, click.target, 0, window && { window }) : await position.display();
        position.current();
        sendLocalWebJson(response, 200, value);
        return true;
      }, undefined, window));
  });
}

// --- Plugin surface slot HTTP ---

type SlotHttpIntent = { intent: "reserve"; mount_id: number; slot_id: string; subjects: ActionSubject[] }
  | { intent: "read"; slot: string; recovery?: ActionSubject }
  | { intent: "close"; slot: string }
  | { intent: "activate"; slot: string; render: string; control: string }
  | { intent: "correct"; slot: string; render: string; correction: NonNullable<ReturnType<typeof positionCorrection>> }
  | { intent: "confirm"; slot: string; render: string; preparation: string }
  | { intent: "cancel"; slot: string; preparation: string };

export interface RenderedSurfaceSlot {
  readonly id: string;
  readonly binding: RetainedSlotControls;
  busy?: boolean;
  prepared?: { id: string; value: SlotPreparation };
}

const slotInvalid = () => new ActionError("actions.input_invalid", "Invalid surface slot request", { text_key: "common.error.invalid" });
const slotExpired = () => new ActionError("actions.provider_changed", "Surface slot changed", { text_key: "workbench.surfaces.error.slot-changed" });
const slotName = (value: unknown): value is string => typeof value === "string" && value.length > 0 && value.length <= 200;
const closedKeys = (value: Record<string, unknown>, ...keys: string[]) => Object.keys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));

function slotIntentOf(body: Record<string, unknown>): SlotHttpIntent {
  const { intent, mount_id, slot_id, subjects, slot, render, control, preparation } = body;
  if (intent === "reserve" && closedKeys(body, "intent", "mount_id", "slot_id", "subjects") && typeof mount_id === "number" && Number.isSafeInteger(mount_id)
    && mount_id > 0 && slotName(slot_id) && Array.isArray(subjects)) {
    const checked = subjects.map(subject => {
      if (!isRecord(subject) || !closedKeys(subject, "kind", "id") || typeof subject.kind !== "string" || !subject.kind.length
        || typeof subject.id !== "string" || !subject.id.length) throw slotInvalid();
      return { kind: subject.kind, id: subject.id };
    });
    return { intent, mount_id, slot_id, subjects: checked };
  }
  if (slotName(slot)) {
    if (intent === "close" && closedKeys(body, "intent", "slot")) return { intent, slot };
    if (intent === "read" && (closedKeys(body, "intent", "slot") || closedKeys(body, "intent", "slot", "recovery")))
      return { intent, slot, recovery: positionRecovery(body.recovery) };
    if (intent === "activate" && closedKeys(body, "intent", "slot", "render", "control") && slotName(render) && slotName(control)) return { intent, slot, render, control };
    if (intent === "correct" && closedKeys(body, "intent", "slot", "render", "correct") && slotName(render)) {
      const correction = positionCorrection(body.correct);
      if (correction) return { intent, slot, render, correction };
    }
    if (intent === "confirm" && closedKeys(body, "intent", "slot", "render", "preparation") && slotName(render) && slotName(preparation)) return { intent, slot, render, preparation };
    if (intent === "cancel" && closedKeys(body, "intent", "slot", "preparation") && slotName(preparation)) return { intent, slot, preparation };
  }
  throw slotInvalid();
}

function slotHeights(slot: SurfaceSlotRecord) {
  const form = [...PRESENTATION_FORM_KINDS].reverse().find(form => slot.slot.accepts_forms?.includes(form));
  switch (form) {
    case "peek": return { narrow: 304, wide: 256 };
    case "card": return { narrow: 232, wide: 192 };
    case "row": return { narrow: 116, wide: 100 };
    default: return { narrow: 86, wide: 76 };
  }
}

async function readSlot({ localHost, hostReference, options }: ProjectRequestContext, slot: SurfaceSlotRecord, signal: AbortSignal,
  current: () => void, deliver: (value: unknown) => void, recovery?: ActionSubject) {
  slot.read?.abort(slotExpired());
  slot.render = undefined;
  const read = slot.read = new AbortController();
  const live = AbortSignal.any([signal, slot.signal, read.signal]);
  const assertReading = () => { live.throwIfAborted(); current(); slot.assertCurrent(); if (slot.read !== read) throw slotExpired(); };
  try {
    return await localHost.surfacePosition(hostReference, { slot: { kind: "plugin-slot", plugin_id: slot.pluginId, slot_id: slot.slot.slot_id }, subjects: [...slot.subjects] },
      projectRoutePrefix(options), live, assertReading, async position => {
        const display = await position.display(recovery), binding = position.captureSlot(display), id = randomUUID();
        position.current(); assertReading(); binding.assertCurrent();
        slot.render = { id, binding };
        const groups = display.groups.map(group => ({ ...group, items: group.items.map(item => ({
          ...item, actions: [], ...(item.notices ? { notices: item.notices.map(({ reason }) => ({ reason })) } : {}),
        })) }));
        deliver({ render: id, display: { ...display, groups }, controls: surfaceSlotLabels(binding) });
        return true;
      }, undefined, slot);
  } finally { if (slot.read === read) slot.read = undefined; }
}

export async function handleSurfaceSlotHttp(context: ProjectRequestContext): Promise<boolean> {
  const { request, response, url, hostReference, localHost, options } = context;
  if (url.pathname !== "/api/contextual/surface-slot") return false;
  try {
    const page = pluginPageRequest(request);
    if (request.method !== "POST" || !page || page.project_id !== hostReference.project_id)
      throw new ActionError("actions.forbidden", "Original plugin page slot credential required", { text_key: "common.error.forbidden" });
    const state = page.surfaceSlot(), input = slotIntentOf(await readLocalWebBody(request, 64_000));
    await page.beforeEffect();
    const deliver = (value: unknown) => { page.assertCurrent(); sendLocalWebJson(response, 200, value); };
    if (input.intent === "reserve") {
      const slot = state.reserve(input.mount_id, input.slot_id, input.subjects);
      deliver({ slot: slot.id, heights: slotHeights(slot) }); return true;
    }
    const slot = state.require(input.slot);
    if (input.intent === "close") { state.close(slot.id); deliver({ closed: true }); return true; }
    if (input.intent === "read") {
      if (!await readSlot(context, slot, page.signal, page.assertCurrent, deliver, input.recovery)) throw slotExpired();
      return true;
    }
    const render = slot.render;
    if (input.intent === "cancel") {
      if (!render?.prepared || render.prepared.id !== input.preparation) throw slotExpired();
      render.prepared = undefined; deliver({ closed: true }); return true;
    }
    if (!render || !("render" in input) || render.id !== input.render || render.busy) throw slotExpired();
    const assertRender = () => { page.assertCurrent(); slot.assertCurrent(); if (slot.render !== render) throw slotExpired(); };
    render.busy = true;
    const prepared = render.prepared;
    render.prepared = undefined;
    try {
      const live = AbortSignal.any([page.signal, slot.signal]);
      if (input.intent === "correct") {
        const updated = await localHost.surfacePosition(hostReference, { slot: { kind: "plugin-slot", plugin_id: slot.pluginId, slot_id: slot.slot.slot_id }, subjects: [...slot.subjects] },
          projectRoutePrefix(options), live, () => { assertRender(); render.binding.assertCurrent(); }, async position => {
            const result = await position.correct(input.correction);
            position.current(); deliver(result); return true;
          }, undefined, slot);
        if (!updated) throw slotExpired();
        return true;
      }
      if (!await localHost.surfaceOperation(hostReference, live, assertRender, async opContext => {
        const operation = slotOperation(opContext, render.binding, projectRoutePrefix(options), assertRender);
        if (input.intent === "confirm") {
          if (!prepared || prepared.id !== input.preparation) throw slotExpired();
          const result = await operation.confirm(prepared.value);
          if (prepared.value.target.kind !== "placement-choice") operation.current();
          deliver({ result: { kind: "invoked", label: prepared.value.target.label, ...(prepared.value.target.kind === "placement-choice" ? { receipt: result } : {}) } });
        } else {
          const control = render.binding.controls.get(input.control);
          if (!control) throw slotExpired();
          const result = await operation.activate(control);
          try {
            operation.current();
            if (result.preparation) {
              const id = randomUUID();
              render.prepared = { id, value: result.preparation };
              deliver({ preparation: id, label: control.label, consequence: control.warning ?? [] });
            } else deliver(result);
          } catch (error) { operation.releaseText(); throw error; }
        }
        return true;
      })) throw slotExpired();
    } finally { render.busy = false; }
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  }
  return true;
}

// --- Surface Home HTTP ---

type HomeTarget = NonNullable<SurfacePluginCard["open" | "enable"]> | NonNullable<SurfacePluginCard["start"]>[number];
type HomeIntent = { kind: "read"; recent_reader?: string; slice?: string; slice_partition?: string | null; verify?: { plugin: string; partition: string | null }[] } | { kind: "click"; owner: string; target: Record<string, unknown> }
  | { kind: "correct"; correction: NonNullable<ReturnType<typeof positionCorrection>> }
  | { kind: "figures"; asked: { id: string; block: SurfaceBlockRequest }[] } | { kind: "available" }
  | ({ kind: "layout"; change: "save" } & HomeLayoutSave) | { kind: "layout"; change: "read" | "undo" | "reset" }
  | { kind: "arrange"; ask: HomeArrangeAsk } | { kind: "draw"; ask: HomeDrawAsk } | { kind: "prepare"; ask: HomeActionAsk } | { kind: "run"; ask: HomeActionAsk }
  | { kind: "keep"; block_id: string; name: string; content: Extract<HomePieceContent, { kind: "card" }> }
  | { kind: "piece"; piece_id: string }
  | { kind: "picture-keep"; content: Uint8Array } | { kind: "picture"; asset: string };

/** What is to be done, by the drawn block that asks or by its place on a card the person kept. */
type HomeActionAsk = { reference: Required<ActionReference>; input: unknown } | { piece_id: string; place: number; preview?: unknown };
type HomeCardAction = Extract<HomeCardItem, { kind: "action" }>;

const invalidHome = () => new ActionError("actions.input_invalid", "Invalid home request", { text_key: "common.error.invalid" });
const homeCardChanged = () => new ActionError("actions.provider_changed", "Home card changed", { text_key: "workbench.surfaces.error.home-changed" });
const homeOutcomeUnknown = (cause: unknown) => new ActionError("actions.outcome_unknown", "Home or authority changed after dispatch", { cause, text_key: "workbench.surfaces.error.check-home" });

interface HomeClick {
  owner: HostPersonEntry; project: LocalHostProjectReference; runtime: MolisWorkProjectRuntime; homeDirectory: string; caller: ActionCallContext;
  client: ActionClient; prefix: string; transport: ReturnType<typeof pluginRouteControl>; textScope: SurfaceTextScope; deliver(value: unknown): void;
}

function homeIntent(body: Record<string, unknown>, click: boolean): HomeIntent {
  if (!isRecord(body)) throw invalidHome();
  if (click) {
    if (Object.keys(body).length !== 2 || typeof body.owner_plugin_id !== "string" || !body.owner_plugin_id.length || body.owner_plugin_id.length > 200 || !isRecord(body.target)) throw invalidHome();
    return { kind: "click", owner: body.owner_plugin_id, target: body.target };
  }
  if (Object.hasOwn(body, "layout")) {
    const layout = body.layout;
    if (Object.keys(body).length !== 1 || !isRecord(layout)) throw invalidHome();
    if (layout.change === "save" && Object.keys(layout).every(key => key === "change" || key === "layout" || key === "pieces" || key === "replacing" || key === "reviewed_layout") && isRecord(layout.layout)) {
      return { kind: "layout", change: "save", ...(layout as unknown as HomeLayoutSave) };
    }
    if ((layout.change === "read" || layout.change === "undo" || layout.change === "reset") && Object.keys(layout).length === 1) return { kind: "layout", change: layout.change };
    throw invalidHome();
  }
  if (Object.hasOwn(body, "arrange") || Object.hasOwn(body, "draw")) {
    const ask = body.arrange ?? body.draw;
    if (Object.keys(body).length !== 1 || !isRecord(ask) || typeof ask.request !== "string" || !ask.request.trim()) throw invalidHome();
    if (ask.previous_requests !== undefined && (!Array.isArray(ask.previous_requests) || !ask.previous_requests.every(message => typeof message === "string" && message.trim()))) throw invalidHome();
    if (body.draw) {
      const page = ask.page_data;
      if (page !== undefined && !(isRecord(page) && Array.isArray(page.items) && page.items.every(item => isRecord(item) && typeof item.kind === "string" && typeof item.id === "string"))) throw invalidHome();
      return { kind: "draw", ask: ask as unknown as HomeDrawAsk };
    }
    if (!Array.isArray(ask.places) || !ask.places.every(place => isRecord(place) && typeof place.ref === "string" && (place.about === undefined || isRecord(place.about) && typeof place.about.kind === "string" && typeof place.about.id === "string"))) throw invalidHome();
    return { kind: "arrange", ask: ask as unknown as HomeArrangeAsk };
  }
  if (Object.hasOwn(body, "prepare") || Object.hasOwn(body, "run")) {
    const ask = body.prepare ?? body.run;
    if (Object.keys(body).length !== 1 || !isRecord(ask)) throw invalidHome();
    let asked: HomeActionAsk;
    if (typeof ask.piece_id === "string" && Number.isSafeInteger(ask.place)) asked = { piece_id: ask.piece_id, place: Number(ask.place), preview: ask.preview };
    else if (isRecord(ask.reference) && typeof ask.reference.provider_id === "string" && typeof ask.reference.capability_id === "string") asked = { reference: { provider_id: ask.reference.provider_id, capability_id: ask.reference.capability_id }, input: ask.input };
    else throw invalidHome();
    return { kind: body.prepare ? "prepare" : "run", ask: asked };
  }
  if (Object.hasOwn(body, "available")) {
    if (Object.keys(body).length !== 1 || body.available !== true) throw invalidHome();
    return { kind: "available" };
  }
  if (Object.hasOwn(body, "figures")) {
    if (Object.keys(body).length !== 1 || !Array.isArray(body.figures) || !body.figures.every(asked => isRecord(asked) && Object.keys(asked).length === 2 && typeof asked.id === "string" && isRecord(asked.block))) throw invalidHome();
    return { kind: "figures", asked: body.figures as { id: string; block: SurfaceBlockRequest }[] };
  }
  if (Object.keys(body).some(key => key !== "recent_reader" && key !== "correct" && key !== "slice" && key !== "slice_partition" && key !== "verify")) throw invalidHome();
  if (body.verify !== undefined && (!Array.isArray(body.verify) || !body.verify.every(value => isRecord(value) && typeof value.plugin === "string" && (value.partition === null || typeof value.partition === "string")))) throw invalidHome();
  const reader = body.recent_reader;
  if (reader !== undefined && (typeof reader !== "string" || !isUuid(reader) || body.correct !== undefined)) throw invalidHome();
  const partition = body.slice_partition;
  if (partition !== undefined && partition !== null && typeof partition !== "string") throw invalidHome();
  if ((body.slice === undefined) !== (partition === undefined) || body.slice !== undefined && (typeof body.slice !== "string" || body.correct !== undefined)) throw invalidHome();
  const correction = positionCorrection(body.correct);
  return correction ? { kind: "correct", correction } : { kind: "read", recent_reader: reader, slice: body.slice, slice_partition: partition, verify: body.verify };
}

function originalTarget(card: SurfacePluginCard | undefined, target: Record<string, unknown>): HomeTarget {
  const key = canonicalJsonText(target, "null");
  const accepted = [card?.open, ...card?.start ?? [], card?.enable].find(candidate => candidate && canonicalJsonText(candidate, "null") === key);
  if (!accepted) throw homeCardChanged();
  return accepted;
}

function exactClickClient(client: ActionClient, caller: ActionCallContext, view: ActionView) {
  const target = actionReferenceOf(view);
  if (!view.action.permissions.every(permission => caller.permissions.includes(permission)) || !caller.allowed_actions?.some(action =>
    sameActionReference(action, target)))
    throw new ActionError("actions.forbidden", "Home action lacks owner authority", { text_key: "common.error.forbidden" });
  return bindActionClient(client, () => ({ ...caller, permissions: view.action.permissions, allowed_actions: [target],
    user_action: { source: "web", conversation_ref: `web:${caller.project_id}`, message_ref: `web:request:${randomUUID()}` } }));
}

async function enablePackage({ client, caller, runtime, transport, deliver }: HomeClick, entry: HomeDirectoryEntry,
  target: Extract<SurfaceHomeEnable, { kind: "project_installation" }>, view: ActionView, assertOfferCurrent: () => void) {
  const records = pluginInstallRecords(runtime.store.db);
  const assertCurrent = () => {
    requireSynchronous(transport.assert_authority_current?.());
    assertOfferCurrent();
    const now = records.get(target.installation.install_id);
    if (!now || !hasPackage(now) || now.plugin_id !== entry.plugin.plugin_id || !sameInstalledRelease(target.installation, now)) throw homeCardChanged();
  };
  const result = await exactClickClient(client, caller, view).invoke({ ...pluginControlActions.enable, ...actionReferenceOf(view) },
    { plugin_id: entry.plugin.plugin_id, expected_installation: target.installation }, {
      ...transport, assert_authority_current: assertCurrent, async beforeEffect() { await transport.beforeEffect(); assertCurrent(); },
    });
  assertCurrent();
  if (result.state !== "running") throw new ActionError("actions.plugin_unavailable", "Plugin failed to start", { text_key: "workbench.project-plugin-stages.start-failed" });
  deliver({ kind: "enabled" });
}

async function enableMembership({ owner, project, runtime, transport, deliver }: HomeClick, entry: HomeDirectoryEntry,
  target: Extract<SurfaceHomeEnable, { kind: "project_membership" }>, card: { assertCurrent(): void; isShownMember(member: string): boolean }) {
  const member = entry.plugin.plugin_id;
  const records = pluginInstallRecords(runtime.store.db);
  const assertCurrent = () => {
    requireSynchronous(transport.assert_authority_current?.());
    const now = records.get(target.installation.install_id);
    if (now && now.plugin_id !== member) throw homeCardChanged();
    if (target.installation.installation_generation === UNSTARTED_GENERATION) {
      if (card.isShownMember(member)) return;
      if (now) throw homeCardChanged();
      card.assertCurrent();
      return;
    }
    if (!now || now.plugin_id !== entry.plugin.plugin_id || !sameInstalledRelease(target.installation, now)) throw homeCardChanged();
    if (card.isShownMember(member)) return;
    card.assertCurrent();
    if (now.state !== "disabled" && now.state !== "installed") throw homeCardChanged();
  };
  await transport.beforeEffect();
  await invokeLocalWebCatalogAction(owner, async () => project, { ...partitionPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID },
    { changes: [{ plugin_id: member, enabled: true }], expected_revision: target.expected_revision }, { signal: transport.signal!, sessionCurrent: assertCurrent });
  requireSynchronous(transport.assert_authority_current?.());
  deliver({ kind: "enabled" });
}

async function clickHomeCard(intent: Extract<HomeIntent, { kind: "click" }>, sample: HomeReadSample, click: HomeClick) {
  const { runtime, homeDirectory, caller, client, prefix, transport, textScope, deliver } = click;
  const object = homeObjectClick(intent.target, intent.owner, sample);
  if (object) {
    const fallback = object.item && assertHomeDisplayReader(sample, object.entry, object.item);
    if (fallback) {
      if (sample.attention?.some(entry => entry.owner_plugin_id === intent.owner && entry.subject.kind === object.subject.kind && entry.subject.id === object.subject.id))
        attentionPositionGuard(sample, { runtime, homeDirectory }, intent.owner, object.subject)();
      const stage = openProvedHomeObject(object.entry, fallback, prefix);
      sample.assertCurrent();
      return deliver(stage);
    }
    if (isPlacementKind(object.kind)) throw homeCardChanged();
    if (object.kind === "peek" && object.item) {
      const row = await projectHomePeek(sample, object.item, transport.signal!, displayValues(sample, client, caller, transport));
      sample.assertCurrent();
      const words = grantSurfaceRowText(row, { ...textScope, once: true });
      try { return deliver({ kind: "peek", row, ...(words.text.length ? { surface_text: words.text } : {}) }); }
      catch (error) { words.release(); throw error; }
    }
    const reader = ownerReader(sample, object.entry, object.subject);
    if (!reader) throw homeCardChanged();
    const opened = await openHomeObject(sample, object.entry, reader, object.subject, client, caller, transport, prefix);
    sample.assertCurrent();
    return deliver(opened);
  }
  const group = sample.description.groups.find(item => item.kind === "plugin" && item.owner_plugin_id === intent.owner);
  const target = originalTarget(group?.plugin_card, intent.target);
  const entry = sample.catalog.entries.find(item => item.plugin.plugin_id === intent.owner && target.installation.scope === item.installation.scope && sameInstalledRelease(target.installation, item.installation));
  if (!entry) throw homeCardChanged();
  const assertCurrent = () => { requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent(); };
  assertCurrent();
  if (target.kind === "home_plugin_settings") return deliver({ kind: "settings", section: "plugins" });
  if (target.kind === "stage") return deliver(stageNavigation(entry, target, prefix));
  const action = target.action;
  const view = [...sample.views].find(item => item.capability_id === action.ref && item.provider.provider_id === action.provider_id);
  if (!view) throw homeCardChanged();
  if (target.kind === "project_installation") return enablePackage(click, entry, target, view, () => { sample.actionsCurrent?.(); sample.catalog.assertProjectCurrent(); });
  if (target.kind === "project_membership") return enableMembership(click, entry, target, { assertCurrent() { sample.actionsCurrent?.(); sample.catalog.assertCurrent(); }, isShownMember: member => sample.catalog.isShownMember(member) });
  assertStageInstallation(entry.installation.scope, entry.record, target.installation);
  if (view.provider.plugin_id !== intent.owner || view.provider.plugin_install_id !== entry.installation.install_id || view.action.scope !== entry.installation.scope) throw homeCardChanged();
  if (target.kind === "form") return deliver(stageNavigation(entry, target, prefix));
  const result = await exactClickClient(client, caller, view).invoke({ ...view, ...actionReferenceOf(view) }, {}, {
    ...transport, assert_authority_current: assertCurrent, async beforeEffect() { await transport.beforeEffect(); assertCurrent(); },
  });
  try { assertCurrent(); }
  catch (error) {
    if (view.operation !== "command") throw error;
    throw homeOutcomeUnknown(error);
  }
  const created = view.action.result_subject ? actionResultSubject(view.action, {}, result) : null;
  if (!created) return deliver({ kind: "invoked", result });
  const retry_open = { kind: "open_result", subject: created.subject, installation: entry.installation };
  const reader = ownerReader(sample, entry, created.subject);
  let stage;
  try {
    if (reader) {
      const opened = await openHomeObject(sample, entry, reader, created.subject, client, caller, transport, prefix);
      sample.assertCurrent();
      stage = opened;
    }
  } catch {
    try {
      requireSynchronous(transport.assert_authority_current?.());
      requireSynchronous(caller.assert_authority_current?.(actionReferenceOf(view), view.action.permissions));
      sample.catalog.assertCurrent();
    } catch (error) { throw homeOutcomeUnknown(error); }
  }
  deliver({ kind: "invoked", result, ...(stage ? { stage } : {}), retry_open });
}

/** The final row fields share the first paint's budget with overview and placement. A title
 * still in flight needs the same session-bound pickup as a slow overview, even after that
 * overview was already delivered. Keep its fields separate from the placement projection. */
function homeDisplayReader(sample: HomeReadSample, context: SurfaceProjectContext): ReturnType<typeof displayValues> {
  const { caller, client, transport, runtime, homeDirectory } = context;
  const read = displayValues(sample, client, caller, transport), deadline = sample.deadline, session = webSurfaceSession();
  if (!session || !deadline?.progressive) return read;
  const pages = pluginPagesFor(homeDirectory);
  return (view, input, signal) => {
    const id = view.provider.plugin_id;
    const live = id && pages.refreshOwner(id, view.provider.project_id ?? null);
    if (!live) return read(view, input, signal);
    const check = () => {
      signal.throwIfAborted();
      requireSynchronous(transport.assert_authority_current?.());
      requireSynchronous(caller.assert_authority_current?.(actionReferenceOf(view), view.action.permissions));
      sample.assertCurrent();
    };
    const source = JSON.stringify(["display", runtime.project_id, caller.actor_id, caller.locale, view.provider.provider_id, view.capability_id]);
    return pages.events.slices.read(live.owner, "home", session, source, JSON.stringify(input), check,
      () => read(view, input, AbortSignal.any([signal, session, live.owner.lifetime.signal])), () => !deadline.active,
      () => pages.events.late(live.owner, "home", session, runtime.project_id));
  };
}

/** Use the inner client only while the project is already open; even metadata must not prepare its plugins. */
export function projectSurfaceHome(host: LocalHost<MolisWorkProjectRuntime>, owner: HostPersonEntry, homeDirectory: string | undefined, readCatalog: SurfaceHomeCatalogReader) {
  const project = projectSurfaceContext(host, owner, homeDirectory, readCatalog);
  return (reference: LocalHostProjectReference, intent: HomeIntent, prefix: string, signal: AbortSignal, deliver: (value: unknown) => void, window?: OfferWindow) =>
    project(reference, signal, undefined, async context => {
      const { runtime, transport, caller, client } = context;
      const eventsClient = bindActionClient(client, () => caller);
      if (intent.kind === "click" && intent.target.kind === "recent_event") {
        const opened = await eventsClient.invoke({ ...homeEventActions.openEvent, provider_id: HOME_PROVIDER_ID }, intent.target.event as HomeEventOpenInput, transport);
        requireSynchronous(transport.assert_authority_current?.());
        const target = opened.target;
        const entry = context.catalog.entries.find(entry => entry.route && (entry.route.shell === target.surface || entry.route.surface === target.surface));
        if (entry?.route) {
          assertStageInstallation(entry.installation.scope, entry.record, entry.installation);
          deliver(stageNavigation(entry, { kind: "stage", view_id: entry.route.view_id, installation: entry.installation }, prefix,
            target.id ? { id: target.id, title: target.title, surface: entry.route.surface } : undefined));
        } else {
          if (!["assistant", "settings", "project-settings"].includes(target.surface)) throw homeCardChanged();
          deliver({ kind: "work_event", target });
        }
        return true;
      }
      const layoutCall = <Input>(action: ActionDefinition<Input, HomeLayoutState>, input: Input) => {
        const current = () => requireSynchronous(transport.assert_authority_current?.());
        return bindActionClient(client, () => caller).invoke({ ...action, provider_id: SURFACES_PROVIDER_ID }, input, {
          signal: transport.signal, locale: transport.locale, assert_authority_current: current, async beforeEffect() { await transport.beforeEffect(); current(); },
        });
      };
      /** What the blocks of an arrangement point at, sent with it, a hidden block's too: its name on the page is what is in it. */
      const shownPieces = (state: HomeLayoutState, contents = true): Pick<HomeLayoutAnswer, "pieces" | "stays_here"> => {
        const shown = state.layout?.blocks.flatMap(block => block.kind === "piece" ? [block.piece_id] : []) ?? [];
        if (!shown.length) return {};
        const own = createHomeLayouts(runtime.store.db, caller);
        const pieces = Object.fromEntries(shown.flatMap(id => { const piece = own.piece(id); return piece ? [[id, piece]] : []; }));
        // The same question the sync asks before it sends one (`homePiecesOwner`).
        const stays_here = Object.values(pieces).filter(({ content, created_at }) => portableConfigProblem({ content, created_at }, HOME_PIECE_MAX_BYTES, "authored") !== null).map(({ piece_id }) => piece_id);
        return { ...(contents ? { pieces } : {}), stays_here };
      };
      if (intent.kind === "layout") {
        // The page steps back by itself; which change an undo names is for whoever made it elsewhere.
        const { change_id: _change, ...state } = await (intent.change === "save" ? layoutCall(homeLayoutActions.save, {
          layout: intent.layout, ...(intent.pieces ? { pieces: intent.pieces } : {}),
          ...(intent.replacing !== undefined ? { replacing: intent.replacing } : {}),
          ...(intent.reviewed_layout !== undefined ? { reviewed_layout: intent.reviewed_layout } : {}),
        }) : layoutCall<{ change_id?: string }>(homeLayoutActions[intent.change], {}));
        requireSynchronous(transport.assert_authority_current?.());
        // A page that saved has what it sent; one that stepped back may be shown content it never had.
        deliver({ ...state, ...shownPieces(state, intent.change !== "save" || Boolean(intent.replacing)) } satisfies HomeLayoutAnswer);
        return true;
      }
      const ownPiece = (id: string) => createHomeLayouts(runtime.store.db, caller).piece(id);
      if (intent.kind === "piece") { deliver(ownPiece(intent.piece_id)); return true; }
      if (intent.kind === "keep") {
        // At the end of the page as the person has it; what stands there by itself stays before it.
        const read = await layoutCall<Record<string, never>>(homeLayoutActions.read, {}), piece_id = randomUUID(), { block_id } = intent;
        // A card is on the page once, whichever window it is kept from.
        if (read.layout?.blocks.some(block => block.id === block_id)) { deliver({ block_id }); return true; }
        const held = homeBlocks(read.layout, [...context.catalog.plugins].sort((one, other) => one.home.order - other.home.order).map(({ plugin_id }) => plugin_id));
        await layoutCall(homeLayoutActions.save, { reviewed_layout: read.layout, layout: { ...(read.layout ?? {}), blocks: [...held, { id: block_id, kind: "piece", piece_id, name: intent.name }] }, pieces: [{ piece_id, content: intent.content }] });
        deliver({ block_id });
        return true;
      }
      if (intent.kind === "arrange" || intent.kind === "draw") {
        const current = () => requireSynchronous(transport.assert_authority_current?.()), assist = createHomeAssist(context.homeDirectory, subject => owner.search?.keptFromAi(reference.project_id, subject) ?? false);
        const call = { signal, async beforeDispatch() { await transport.beforeEffect(); current(); } };
        const answer = intent.kind === "arrange" ? await assist.arrange(intent.ask, call) : await assist.draw(intent.ask, homePageActions(await bindActionClient(client, () => caller).discover(), reference.project_id), call);
        current(); deliver(answer);
        return true;
      }
      if (intent.kind === "prepare" || intent.kind === "run") {
        // From a drawn block: its own words, and only what such a block may ask for. From a card the person kept: what stands on that card, exactly.
        const { ask } = intent, item = "piece_id" in ask ? ownPiece(ask.piece_id)?.content : undefined, kept = item?.kind === "card" && "place" in ask ? item.items[ask.place] : undefined;
        if ("piece_id" in ask && kept?.kind !== "action") throw homeCardChanged();
        const asked = "reference" in ask ? ask : { reference: (kept as HomeCardAction).reference, input: (kept as HomeCardAction).input };
        const { card, view, input } = await draftHomeAction(context.homeDirectory, client, caller, asked, activeLocale(), { onCard: "piece_id" in ask });
        const assertCurrent = () => {
          requireSynchronous(transport.assert_authority_current?.());
          requireSynchronous(caller.assert_authority_current?.(actionReferenceOf(view), view.action.permissions));
        };
        assertCurrent();
        if (intent.kind === "prepare") { deliver(card); return true; }
        if ("piece_id" in ask && (!card.preview || ask.preview !== card.preview)) throw homeCardChanged();
        const output = await exactClickClient(client, caller, view).invoke({ ...asked.reference, operation: view.operation, action: view.action }, input, {
          ...transport, signal, assert_authority_current: assertCurrent, async beforeEffect() { await transport.beforeEffect(); assertCurrent(); },
        });
        try { assertCurrent(); }
        catch (error) {
          if (view.operation !== "command") throw error;
          throw homeOutcomeUnknown(error);
        }
        deliver({ output: output ?? null });
        return true;
      }
      if (intent.kind === "picture-keep" || intent.kind === "picture") {
        const person = { actor_id: caller.actor_id, project_id: reference.project_id }, current = () => requireSynchronous(transport.assert_authority_current?.());
        const answer = intent.kind === "picture" ? { home: context.homeDirectory, record: homePicture(context.homeDirectory, person, intent.asset) }
          : await keepHomePicture(context.homeDirectory, person, intent.content, { signal, async beforeEffect() { await transport.beforeEffect(); current(); } });
        current(); deliver(answer);
        return true;
      }
      if (intent.kind === "figures" || intent.kind === "available") {
        const read = bindActionClient(client, () => ({ ...caller, query_only: true, allowed_effects: narrowAllowedEffects(caller.allowed_effects, READ_ONLY_EFFECTS) }));
        const call = <Input, Output>(action: ActionDefinition<Input, Output>, input: Input) => read.invoke({ ...action, provider_id: SURFACES_PROVIDER_ID }, input, { ...transport, signal });
        const answer: HomeFiguresAnswer | HomeOffersAnswer = intent.kind === "available" ? await call(surfaceCompositionActions.blocks, {})
          : { figures: Object.fromEntries((await call(surfaceCompositionActions.readBlocks, { blocks: intent.asked.map(asked => asked.block) })).results.map((result, index) => [intent.asked[index]!.id, result])) };
        requireSynchronous(transport.assert_authority_current?.());
        const owned = "blocks" in answer ? answer.blocks.map(block => ({ owner: block.plugin_id, shown: block }))
          : intent.kind === "figures" ? intent.asked.map(asked => ({ owner: asked.block.plugin_id, shown: answer.figures[asked.id] })) : [];
        const words = grantSurfaceFigureText(context.catalog.entries, owned, context.textScope);
        try { deliver({ ...answer, ...(words.text.length ? { surface_text: words.text } : {}) }); }
        catch (error) { words.release(); throw error; }
        return true;
      }
      const deadline = intent.kind !== "click" || intent.target.kind === "peek" ? startSurfaceRead(signal, intent.kind === "read" && webSurfaceSession() ? intent.slice ? "slice" : "home" : "bounded") : undefined;
      try {
        if (intent.kind === "read" && intent.verify?.length && homeDirectory) {
          const pages = pluginPagesFor(homeDirectory), session = webSurfaceSession();
          if (session) for (const { plugin } of context.catalog.entries) {
            const partition = plugin.scope === "home" ? null : reference.project_id;
            if (!intent.verify.some(item => item.plugin === plugin.plugin_id && item.partition === partition)) continue;
            const live = pages.refreshOwner(plugin.plugin_id, partition);
            if (live) pages.events.slices.recheck(live.owner, "home", session);
          }
        }
        if (intent.kind === "read" && intent.slice) {
          const entries = context.catalog.entries.filter(entry => entry.plugin.plugin_id === intent.slice
            && (entry.plugin.scope === "home" ? null : reference.project_id) === intent.slice_partition);
          context = { ...context, catalog: { ...context.catalog, entries, plugins: entries.map(entry => entry.plugin) } };
        }
        const [sample, recent] = await Promise.all([composeSurface(context, { slot: { kind: "home" } }, deadline),
          intent.kind === "read" ? readSurfaceRecent(client, caller, context.homeDirectory, runtime, signal, intent) : undefined]);
        requireSynchronous(transport.assert_authority_current?.());
        const deliverCurrent = (result: unknown) => { requireSynchronous(transport.assert_authority_current?.()); deliver(result); };
        if (intent.kind === "read") {
          const display = await projectHomeDisplay(sample, signal, homeDisplayReader(sample, context));
          if (recent) {
            display.recent = recent.recent;
            const partitions = { ...display.slice_partitions };
            for (const { owner: ownerId, partition } of recent.owners) if (!partitions[ownerId]?.includes(partition))
              partitions[ownerId] = [...partitions[ownerId] ?? [], partition];
            display.slice_partitions = partitions;
          }
          sample.assertCurrent();
          const words = grantSurfaceHomeText(sample, display, context.textScope);
          const layout = intent.slice ? undefined : await layoutCall<Record<string, never>>(homeLayoutActions.read, {}).catch(error => { words.release(); throw error; });
          // What the plugins running here draw themselves comes with the whole page: where one stands, and how tall, is known before its frame is.
          const views = intent.slice ? {} : { views: context.catalog.entries.flatMap(entry => entry.homeViews) };
          try { deliverCurrent({ ...display, ...views, ...(words.text.length ? { surface_text: words.text } : {}), ...(layout ? { layout, ...shownPieces(layout) } : {}) }); }
          catch (error) { words.release(); throw error; }
        } else if (intent.kind === "correct") {
          deliverCurrent(await correctSurfacePosition(sample, context, { kind: "home" }, sample.description.groups, intent.correction, displayValues(sample, client, caller, transport)));
        } else if (isPlacementKind(intent.target.kind)) {
          const object = homeObjectClick(intent.target, intent.owner, sample);
          if (!window || !object?.item || !object.revision) throw homeCardChanged();
          const current = () => { requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent(); };
          const result = await preparePositionPlacement(sample, context, object.item, intent.target.kind, object.revision, { window }, current);
          current(); deliverCurrent(result);
        } else await clickHomeCard(intent, sample, { owner, project: reference, runtime, homeDirectory: context.homeDirectory, caller, client, prefix, transport, textScope: context.textScope, deliver: deliverCurrent });
        return true;
      } finally { deadline?.dispose(); }
    }, window);
}

const HOME_SURFACE_PATH = "/api/host/surface-home";
const HOME_SURFACE_CLICK_PATH = HOME_SURFACE_PATH + "/click";
export const isSurfaceHomePath = (pathname: string) => pathname === HOME_SURFACE_PATH || pathname === HOME_SURFACE_CLICK_PATH || pathname === HOME_PICTURE_PATH;
/** An arrangement carries what the person drew and what was made for them, so it may be far larger than a click. */
const HOME_BODY_BYTES = 8 * 1024 * 1024;

export async function handleSurfaceHomeHttp(context: ProjectRequestContext): Promise<boolean> {
  const { request, response, url, localHost, hostReference, options } = context;
  if (!isSurfaceHomePath(url.pathname)) return false;
  const click = url.pathname === HOME_SURFACE_CLICK_PATH;
  const disconnected = new AbortController();
  const cancel = () => { if (!response.writableEnded) disconnected.abort(new ActionError("actions.cancelled", "Home request ended", { text_key: "common.error.cancelled" })); };
  request.once("aborted", cancel); response.once("close", cancel);
  try {
    const picture = url.pathname === HOME_PICTURE_PATH;
    if (request.method !== "POST" && !(picture && request.method === "GET")) { writeLocalJson(response, 405, { error: "Method not allowed" }); return true; }
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Home requires the workbench owner", { text_key: "common.error.forbidden" });
    if (!options.project) throw new ActionError("actions.scope_mismatch", "Home requires a current project", { text_key: "workbench.local.error.open-project" });
    if (picture) {
      let found: { home: string; record: AssetBlobRecord } | undefined;
      const intent = request.method === "GET" ? { kind: "picture" as const, asset: url.searchParams.get("asset") ?? "" } : { kind: "picture-keep" as const, content: await readHomePictureBody(request) };
      if (!await localHost.surfaceHome(hostReference, intent, projectRoutePrefix(options), disconnected.signal, result => { if (intent.kind === "picture") found = result as typeof found; else sendLocalWebJson(response, 200, result); })) throw new ActionError("actions.unavailable", "Project not open", { text_key: "workbench.local.error.open-project" });
      if (found) await sendHomePicture(found.home, found.record, response, disconnected.signal);
      return true;
    }
    const body = await readLocalWebBody(request, HOME_BODY_BYTES), scope = positionOfferScope(hostReference.project_id, "home");
    if (!click && Object.keys(body).length === 1 && Object.hasOwn(body, "offer")) {
      const offer = positionOfferIntent(body.offer);
      if (!offer) throw invalidHome();
      const claimed = takePositionOffer(scope, offer);
      if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
      try { if (!await confirmPositionOffer(localHost, hostReference, disconnected.signal, undefined, claimed, response)) throw homeCardChanged(); }
      finally { claimed.window.close(); }
      return true;
    }
    if (!click && Object.keys(body).length === 1 && Object.hasOwn(body, "release_text")) {
      const ids = body.release_text;
      if (!Array.isArray(ids) || ids.length > 256 || ids.some(id => typeof id !== "string")) throw invalidHome();
      if (context.serverOptions.homeDirectory) pluginPagesFor(context.serverOptions.homeDirectory).releaseText(ids as string[], hostReference.project_id);
      sendLocalWebJson(response, 200, { released: true }); return true;
    }
    const intent = homeIntent(body, click);
    const delivered = await withPositionOfferWindow(scope, intent.kind === "click" && isPlacementKind(intent.target.kind), window =>
      localHost.surfaceHome(hostReference, intent, projectRoutePrefix(options), disconnected.signal, result => sendLocalWebJson(response, 200, result), window));
    if (!delivered) throw new ActionError("actions.unavailable", "Project not open", { text_key: "workbench.local.error.open-project" });
  } catch (error) {
    if (!response.destroyed) sendLocalWebRefusal(response, error);
  } finally {
    request.removeListener("aborted", cancel); response.removeListener("close", cancel);
  }
  return true;
}
