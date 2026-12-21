import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { homeEventActions, type HomeEventOpenInput } from "./home-event-actions.js";
import { readSurfaceRecent } from "./surface-home-recent.js";
import { HOME_PROVIDER_ID } from "./home-actions.js";
import { webSurfaceSession } from "@molis-ai/molis-work-host-base";
import { isUuid } from "@molis-ai/molis-work-contracts/platform/uuid";
import { randomUUID } from "node:crypto";
import { ActionError, actionResultSubject, bindActionClient, requireSynchronous, type ActionCallContext, type ActionClient, type ActionDefinition, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { homeLayoutActions, SURFACES_PROVIDER_ID, type HomeBlock, type HomeCustomPageAsset, type HomeLayout, type HomeLayoutState, type SurfaceHomeEnable, type SurfacePluginCard } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { createHomeCustomPages, startSurfaceRead } from "@molis-ai/molis-work-service-surfaces";
import { assertStageInstallation, sameInstalledRelease } from "./installed-stage-identity.js";
import { hasPackage } from "./installed-release.js";
import type { LocalHost } from "./local-host.js";
import { pluginControlActions } from "./plugin-install-actions.js";
import { PROJECT_WORKSPACE_PROVIDER_ID, projectPluginActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { invokeLocalWebCatalogAction } from "./local-web-actions.js";
import { pluginInstallRecords } from "./plugin-install-records.js";
import { pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import { grantSurfaceHomeText } from "./surface-home-text.js";
import { pluginRouteControl } from "./plugin-route-control.js";
import type { MolisWorkProjectRuntime } from "./project-host-options.js";
import { UNSTARTED_GENERATION, type HomeDirectoryEntry, type SurfaceHomeCatalogReader } from "./surface-home-directory.js";
import { homeReference as reference, ownerReader, projectHomeDisplay, projectHomePeek, type HomeReadSample } from "./surface-home-display.js";
import { assertHomeDisplayReader, homeObjectClick, openHomeObject, openProvedHomeObject, stageNavigation } from "./surface-home-open.js";
import { composeSurface, displayValues, preparePositionPlacement, projectSurfaceContext } from "./surface-project-read.js";
import { readLocalWebBody, sendLocalWebRefusal, sendLocalWebJson, writeLocalJson } from "./web-http.js";
import { projectRoutePrefix, type ProjectRequestContext } from "./web-project-context.js";
import { attentionPositionGuard, correctSurfacePosition, positionCorrection } from "./surface-position-correction.js";
import { confirmPositionOffer, positionOfferScope } from "./surface-position-http.js";
import { positionOfferIntent, takePositionOffer, withPositionOfferWindow, type OfferWindow } from "./surface-position-offers.js";
import { isPlacementKind } from "./surface-placement.js";

type Target = NonNullable<SurfacePluginCard["open" | "enable"]> | NonNullable<SurfacePluginCard["start"]>[number];
type Intent = { kind: "read"; recent_reader?: string; slice?: string; slice_partition?: string | null; verify?: { plugin: string; partition: string | null }[] } | { kind: "click"; owner: string; target: Record<string, unknown> }
  | { kind: "correct"; correction: NonNullable<ReturnType<typeof positionCorrection>> }
  | { kind: "layout"; change: "save"; layout: HomeLayout } | { kind: "layout"; change: "undo" | "reset" };

const invalid = () => new ActionError("actions.input_invalid", "Invalid home request", { text_key: "common.error.invalid" });
const changed = () => new ActionError("actions.provider_changed", "Home card changed", { text_key: "workbench.surfaces.error.home-changed" });
const unknown = (cause: unknown) => new ActionError("actions.outcome_unknown", "Home or authority changed after dispatch", { cause, text_key: "workbench.surfaces.error.check-home" });

/** One home card click: who clicked in which project and runtime, the request's transport fence, and where the answer goes. */
interface HomeClick {
  owner: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects; project: LocalHostProjectReference; runtime: MolisWorkProjectRuntime; homeDirectory: string; caller: ActionCallContext;
  client: ActionClient; prefix: string; transport: ReturnType<typeof pluginRouteControl>; deliver(value: unknown): void;
}
function homeIntent(body: Record<string, unknown>, click: boolean): Intent {
  if (!isRecord(body)) throw invalid();
  if (click) {
    if (Object.keys(body).length !== 2 || typeof body.owner_plugin_id !== "string" || !body.owner_plugin_id.length || body.owner_plugin_id.length > 200 || !isRecord(body.target)) throw invalid();
    return { kind: "click", owner: body.owner_plugin_id, target: body.target };
  }
  // The person's home layout: saved as it is (the action checks its shape), or one step back, or the default again.
  if (Object.hasOwn(body, "layout")) {
    const layout = body.layout;
    if (Object.keys(body).length !== 1 || !isRecord(layout)) throw invalid();
    if (layout.change === "save" && Object.keys(layout).length === 2 && isRecord(layout.layout)) return { kind: "layout", change: "save", layout: layout.layout as unknown as HomeLayout };
    if ((layout.change === "undo" || layout.change === "reset") && Object.keys(layout).length === 1) return { kind: "layout", change: layout.change };
    throw invalid();
  }
  if (Object.keys(body).some(key => key !== "recent_reader" && key !== "correct" && key !== "slice" && key !== "slice_partition" && key !== "verify")) throw invalid();
  if (body.verify !== undefined && (!Array.isArray(body.verify) || !body.verify.every(value => isRecord(value) && typeof value.plugin === "string" && (value.partition === null || typeof value.partition === "string")))) throw invalid();
  const reader = body.recent_reader;
  if (reader !== undefined && (typeof reader !== "string" || !isUuid(reader) || body.correct !== undefined)) throw invalid();
  const partition = body.slice_partition;
  if (partition !== undefined && partition !== null && typeof partition !== "string") throw invalid();
  if ((body.slice === undefined) !== (partition === undefined)
    || body.slice !== undefined && (typeof body.slice !== "string" || body.correct !== undefined)) throw invalid();
  const correction = positionCorrection(body.correct);
  return correction ? { kind: "correct", correction } : { kind: "read", recent_reader: reader, slice: body.slice, slice_partition: partition, verify: body.verify };
}

function originalTarget(card: SurfacePluginCard | undefined, target: Record<string, unknown>): Target {
  const key = canonicalJsonText(target, "null");
  const accepted = [card?.open, ...card?.start ?? [], card?.enable].find(candidate => candidate && canonicalJsonText(candidate, "null") === key);
  if (!accepted) throw changed();
  return accepted;
}

function exactClickClient(client: ActionClient, caller: ActionCallContext, view: ActionView) {
  const target = reference(view);
  if (!view.action.permissions.every(permission => caller.permissions.includes(permission)) || !caller.allowed_actions?.some(action =>
    action.capability_id === target.capability_id && action.provider_id === target.provider_id))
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
    if (!now || !hasPackage(now) || now.plugin_id !== entry.plugin.plugin_id
      || !sameInstalledRelease(target.installation, now)) throw changed();
  };
  // The lifecycle checks disabled before its first write. After the legitimate enable it still checks this edition, which is now running.
  const result = await exactClickClient(client, caller, view).invoke({ ...pluginControlActions.enable, ...reference(view) },
    { plugin_id: entry.plugin.plugin_id, expected_installation: target.installation }, {
      ...transport, assert_authority_current: assertCurrent, async beforeEffect() { await transport.beforeEffect(); assertCurrent(); },
    });
  assertCurrent();
  if (result.state !== "running") throw new ActionError("actions.plugin_unavailable", "Plugin failed to start", { text_key: "workbench.project-plugin-stages.start-failed" });
  deliver({ kind: "enabled" });
}

/**
 * A removed native plugin returns through Projects' own membership setter (batch 20) with the revision this card showed. Until the
 * member is saved, the card and the exact disabled installation it named must still be current; Projects checks the revision in its
 * transaction. Once the member is shown again only the edition is checked: the Runtime may already be starting it, and a member someone
 * else saved meanwhile has moved the revision, which Projects refuses.
 */
async function enableMembership({ owner, project, runtime, transport, deliver }: HomeClick, entry: HomeDirectoryEntry,
  target: Extract<SurfaceHomeEnable, { kind: "project_membership" }>, card: { assertCurrent(): void; isShownMember(member: string): boolean }) {
  const member = entry.plugin.plugin_id;
  const records = pluginInstallRecords(runtime.store.db);
  const assertCurrent = () => {
    requireSynchronous(transport.assert_authority_current?.());
    const now = records.get(target.installation.install_id);
    if (now && now.plugin_id !== member) throw changed();
    // A card drawn from an installed Manifest (taken out before it ever ran here) has no row behind it: until the member is shown again, the
    // card must still be current and no installation may have appeared since.
    if (target.installation.installation_generation === UNSTARTED_GENERATION) {
      if (card.isShownMember(member)) return;
      if (now) throw changed();
      card.assertCurrent();
      return;
    }
    if (!now || now.plugin_id !== entry.plugin.plugin_id
      || !sameInstalledRelease(target.installation, now)) throw changed();
    if (card.isShownMember(member)) return;
    card.assertCurrent();
    // Per-partition built-in installations stay `installed` in the Home table when removed from a partition (`surface-home-directory.ts`).
    if (now.state !== "disabled" && now.state !== "installed") throw changed();
  };
  await transport.beforeEffect();
  // Saved even when the Runtime switch then fails: that 503 is Projects' receipt, passed on as it is, and a retry with this card is stale.
  await invokeLocalWebCatalogAction(owner, async () => project, { ...projectPluginActions.set, provider_id: PROJECT_WORKSPACE_PROVIDER_ID },
    { plugin_id: member, enabled: true, expected_revision: target.expected_revision }, { signal: transport.signal!, sessionCurrent: assertCurrent });
  requireSynchronous(transport.assert_authority_current?.());
  deliver({ kind: "enabled" });
}

async function clickHomeCard(intent: Extract<Intent, { kind: "click" }>, sample: HomeReadSample, click: HomeClick) {
  const { runtime, homeDirectory, caller, client, prefix, transport, deliver } = click;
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
    if (isPlacementKind(object.kind)) throw changed();
    if (object.kind === "peek" && object.item) {
      const row = await projectHomePeek(sample, object.item, transport.signal!, displayValues(sample, client, caller, transport));
      sample.assertCurrent();
      return deliver({ kind: "peek", row });
    }
    const reader = ownerReader(sample, object.entry, object.subject);
    if (!reader) throw changed();
    const opened = await openHomeObject(sample, object.entry, reader, object.subject, client, caller, transport, prefix);
    sample.assertCurrent();
    return deliver(opened);
  }
  const group = sample.description.groups.find(item => item.kind === "plugin" && item.owner_plugin_id === intent.owner);
  const target = originalTarget(group?.plugin_card, intent.target);
  const entry = sample.catalog.entries.find(item => item.plugin.plugin_id === intent.owner && target.installation.scope === item.installation.scope
    && sameInstalledRelease(target.installation, item.installation));
  if (!entry) throw changed();
  const assertCurrent = () => { requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent(); };
  assertCurrent();
  if (target.kind === "home_plugin_settings") return deliver({ kind: "settings", section: "plugins" });
  if (target.kind === "stage") return deliver(stageNavigation(entry, target, prefix));
  const action = target.action;
  const view = [...sample.views].find(item => item.capability_id === action.ref && item.provider.provider_id === action.provider_id);
  if (!view) throw changed();
  if (target.kind === "project_installation") return enablePackage(click, entry, target, view, () => {
    sample.actionsCurrent?.(); sample.catalog.assertProjectCurrent();
  });
  if (target.kind === "project_membership") return enableMembership(click, entry, target, {
    assertCurrent() { sample.actionsCurrent?.(); sample.catalog.assertCurrent(); }, isShownMember: member => sample.catalog.isShownMember(member),
  });
  assertStageInstallation(entry.installation.scope, entry.record, target.installation);
  if (view.provider.plugin_id !== intent.owner || view.provider.plugin_install_id !== entry.installation.install_id || view.action.scope !== entry.installation.scope) throw changed();
  if (target.kind === "form") return deliver(stageNavigation(entry, target, prefix));
  const result = await exactClickClient(client, caller, view).invoke({ ...view, ...reference(view) }, {}, {
    ...transport, assert_authority_current: assertCurrent, async beforeEffect() { await transport.beforeEffect(); assertCurrent(); },
  });
  try { assertCurrent(); }
  catch (error) {
    if (view.operation !== "command") throw error;
    throw unknown(error);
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
    // The command returned its result. A changed reader cannot roll it back or justify calling the command again.
    try {
      requireSynchronous(transport.assert_authority_current?.());
      requireSynchronous(caller.assert_authority_current?.(reference(view), view.action.permissions));
      sample.catalog.assertCurrent();
    } catch (error) { throw unknown(error); }
  }
  deliver({ kind: "invoked", result, ...(stage ? { stage } : {}), retry_open });
}

/** Use the inner client only while the project is already open; even metadata must not prepare its plugins. */
export function projectSurfaceHome(host: LocalHost<MolisWorkProjectRuntime>, owner: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, homeDirectory: string | undefined, readCatalog: SurfaceHomeCatalogReader) {
  const project = projectSurfaceContext(host, owner, homeDirectory, readCatalog);
  return (reference: LocalHostProjectReference, intent: Intent, prefix: string, signal: AbortSignal, deliver: (value: unknown) => void, window?: OfferWindow) => {
    return project(reference, signal, undefined, async context => {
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
          // Only platform surfaces take this path. Plugin pages still require the exact installed stage above.
          if (!["assistant", "settings", "project-settings"].includes(target.surface)) throw changed();
          deliver({ kind: "work_event", target });
        }
        return true;
      }
      const layoutCall = <Input>(action: ActionDefinition<Input, HomeLayoutState>, input: Input) => {
        const current = () => requireSynchronous(transport.assert_authority_current?.());
        return bindActionClient(client, () => caller).invoke({ ...action, provider_id: SURFACES_PROVIDER_ID }, input, { signal: transport.signal, locale: transport.locale,
          assert_authority_current: current, async beforeEffect() { await transport.beforeEffect(); current(); } });
      };
      if (intent.kind === "layout") {
        const state = await (intent.change === "save" ? layoutCall(homeLayoutActions.save, { layout: intent.layout })
          : layoutCall<Record<string, never>>(homeLayoutActions[intent.change], {}));
        requireSynchronous(transport.assert_authority_current?.());
        deliver(state);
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
          const display = await projectHomeDisplay(sample, signal, displayValues(sample, client, caller, transport));
          if (recent) {
            display.recent = recent.recent;
            // A declared source may have no overview or card. Its completion still belongs to this page.
            const partitions = { ...display.slice_partitions };
            for (const { owner, partition } of recent.owners) if (!partitions[owner]?.includes(partition))
              partitions[owner] = [...partitions[owner] ?? [], partition];
            display.slice_partitions = partitions;
          }
          sample.assertCurrent();
          const words = homeDirectory ? grantSurfaceHomeText(sample, display, { home: homeDirectory, project_id: reference.project_id, actor_id: caller.actor_id,
            record: installation => installation.scope === "home" ? owner.shelf?.installation(installation.install_id)
              : pluginInstallRecords(runtime.store.db).get(installation.install_id) }) : undefined;
          // A whole read carries the person's layout; a slice changes one plugin's rows and keeps the layout the page already has.
          const layout = intent.slice ? undefined : await layoutCall<Record<string, never>>(homeLayoutActions.read, {}).catch(error => { words?.release(); throw error; });
          const customBlocks = layout?.layout?.blocks.filter((block): block is Extract<HomeBlock, { kind: "custom_page" }> => block.kind === "custom_page" && !block.hidden) ?? [];
          let customPages: Record<string, HomeCustomPageAsset> | undefined;
          if (customBlocks.length) {
            const hasTable = runtime.store.db.prepare<[], { ok: number }>(
              "SELECT 1 AS ok FROM sqlite_master WHERE type = 'table' AND name = 'home_custom_pages'",
            ).get();
            if (hasTable) {
              const store = createHomeCustomPages(runtime.store.db, caller);
              const found: Record<string, HomeCustomPageAsset> = {};
              for (const block of customBlocks) {
                if (Object.hasOwn(found, block.asset_id)) continue;
                const asset = store.read(block.asset_id);
                if (asset) found[block.asset_id] = asset;
              }
              if (Object.keys(found).length) customPages = found;
            }
          }
          try { deliverCurrent({ ...display, ...(words?.text.length ? { surface_text: words.text } : {}), ...(layout ? { layout } : {}), ...(customPages ? { custom_pages: customPages } : {}) }); }
          catch (error) { words?.release(); throw error; }
        } else if (intent.kind === "correct") {
          deliverCurrent(await correctSurfacePosition(sample, context, { kind: "home" }, sample.description.groups, intent.correction,
            displayValues(sample, client, caller, transport)));
        } else if (isPlacementKind(intent.target.kind)) {
          const object = homeObjectClick(intent.target, intent.owner, sample);
          if (!window || !object?.item || !object.revision) throw changed();
          const current = () => { requireSynchronous(transport.assert_authority_current?.()); sample.assertCurrent(); };
          const result = await preparePositionPlacement(sample, context, object.item, intent.target.kind, object.revision, { window }, current);
          current(); deliverCurrent(result);
        } else await clickHomeCard(intent, sample, { owner, project: reference, runtime, homeDirectory: context.homeDirectory, caller, client, prefix, transport, deliver: deliverCurrent });
        return true;
      } finally { deadline?.dispose(); }
    }, window);
  };
}

const HOME_SURFACE_PATH = "/api/host/surface-home";
const HOME_SURFACE_CLICK_PATH = HOME_SURFACE_PATH + "/click";
export const isSurfaceHomePath = (pathname: string) => pathname === HOME_SURFACE_PATH || pathname === HOME_SURFACE_CLICK_PATH;

export async function handleSurfaceHomeHttp(context: ProjectRequestContext): Promise<boolean> {
  const { request, response, url, localHost, hostReference, options } = context;
  if (!isSurfaceHomePath(url.pathname)) return false;
  const click = url.pathname === HOME_SURFACE_CLICK_PATH;
  const disconnected = new AbortController();
  const cancel = () => { if (!response.writableEnded) disconnected.abort(new ActionError("actions.cancelled", "Home request ended", { text_key: "common.error.cancelled" })); };
  request.once("aborted", cancel); response.once("close", cancel);
  try {
    if (request.method !== "POST") {
      writeLocalJson(response, 405, { error: "Method not allowed" }); return true;
    }
    if (pluginPageRequest(request)) throw new ActionError("actions.forbidden", "Home requires the workbench owner", { text_key: "common.error.forbidden" });
    if (!options.project) throw new ActionError("actions.scope_mismatch", "Home requires a current project", { text_key: "workbench.local.error.open-project" });
    const body = await readLocalWebBody(request, 64_000), scope = positionOfferScope(hostReference.project_id, "home");
    if (!click && Object.keys(body).length === 1 && Object.hasOwn(body, "offer")) {
      const offer = positionOfferIntent(body.offer);
      if (!offer) throw invalid();
      const claimed = takePositionOffer(scope, offer);
      if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
      try { if (!await confirmPositionOffer(localHost, hostReference, disconnected.signal, undefined, claimed, response)) throw changed(); }
      finally { claimed.window.close(); }
      return true;
    }
    if (!click && Object.keys(body).length === 1 && Object.hasOwn(body, "release_text")) {
      const ids = body.release_text;
      if (!Array.isArray(ids) || ids.length > 256 || ids.some(id => typeof id !== "string")) throw invalid();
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
