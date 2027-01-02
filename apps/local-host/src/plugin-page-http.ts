import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { projectDirectoryActions } from "@molis-ai/molis-work-contracts/modules/projects";
import { type ActionCallContext, ActionError, actionErrorFromAvailability, type ActionReference, LOCAL_PERSON_ACTOR_ID, PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { isRecord } from "@molis-ai/molis-work-contracts/platform/json";
import { type AgentConversationBoardFrame, type AgentConversationBoardView, agentRunPatch, type AgentRunRef, type AgentRunStreamFrame, type AgentRuntimeAdapter, type AgentRunView, type AgentSessionRef, isTerminalAgentPhase, PLUGIN_RUN_PICTURE_PATH } from "@molis-ai/molis-work-contracts/services/agent-host";
import { hostLog, WEB_PAGE_SESSION_HEADER, webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import type { PluginInstance } from "@molis-ai/molis-work-plugin-runtime";
import { BUILDER_PLUGIN_ID, builderManifest, isStudioDraftInstallId, PLUGIN_STUDIO_INSTALL_ID, PLUGIN_STUDIO_PROVIDER_ID } from "@molis-ai/molis-work-plugin-studio";
import { registerPluginText } from "@molis-ai/molis-work-ui-host";
import { hostSurfaceByManifestId } from "./host-surfaces.js";
import { LOCAL_OWNER_PERMISSIONS } from "./local-web-actions.js";
import { bindLocalWebActions, localWebActionContext } from "./local-web-actions.js";
import { isPluginPageUrl, pageContextReader, type PageActionRequest } from "./plugin-actions-client.js";
import { projectWorkspaceContext } from "./mcp-authority.js";
import { pageConnectionNeed, pageConnectionSlot } from "./plugin-connection-slots-http.js";
import { DISABLED_IN_PROJECT, pluginOffHere } from "./plugin-install-records.js";
import { pageLetter } from "./plugin-letter-http.js";
import { pageGrantCard } from "./plugin-grant-card-http.js";
import { pageSendCard } from "./plugin-send-card-http.js";
import { pageMountSelection, pluginPageRequest, pluginPagesFor } from "./plugin-page-authority.js";
import { PAGE_INSTALL_MAX_BYTES, pagePackageInstall } from "./plugin-page-install-http.js";
import { versionStaysOpen } from "./plugin-version-open.js";
import type { HostActionClients, HostProjects } from "./project-host-ports.js";
import { runReader } from "./web-mcp-action-settings.js";
import { runtimePanelView, runtimeStageOwner, stageEntryFor } from "./project-plugin-stages.js";
import { projectPluginPlatform, runningProjectPluginState } from "./project-plugin-state.js";
import { SHARED_STREAM_HEADER, type StreamOut } from "./plugin-shared-streams.js";
import { TEAM_PAGE_DRAFT_BODY_BYTES, teamPageDraft } from "./team-page-drafts.js";
import { platformSurfaceText } from "./ui-text-provider.js";
import { markSyncUnchanged, readLocalWebBody, respondLocalWebRefusal, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import type { WebRequestContext } from "./web-routing.js";
import { handlePageLocales } from "./web-appearance.js";

type StreamPage = Pick<NonNullable<ReturnType<typeof pluginPageRequest>>, "actor_id" | "install_id" | "plugin_id" | "project_id" | "beforeEffect" | "signal">;

const sseFrame = (value: AgentConversationBoardFrame | AgentRunStreamFrame) => `data: ${JSON.stringify(value)}\n\n`;
/** A page follows its own plugin's conversations. The Studio is a platform entry whose drafts each own theirs, in the person's space (`studioDraftInstallId`): its own page follows those, and no plugin's page does. */
const samePageOwner = (page: StreamPage, owner: { project_id?: string; plugin_id?: string; install_id?: string; actor_id?: string } | undefined) =>
  owner !== undefined && owner.plugin_id === page.plugin_id && owner.actor_id === page.actor_id
  && (page.plugin_id === BUILDER_PLUGIN_ID && page.install_id === PLUGIN_STUDIO_INSTALL_ID
    ? owner.project_id === PERSONAL_SPACE_PROJECT_ID && owner.install_id !== undefined && isStudioDraftInstallId(owner.install_id)
    : owner.project_id === page.project_id && owner.install_id === page.install_id);

/**
 * Writes a page's stream to its own response, or, where the window names its shared connection, to a place on that: the request is then answered
 * as soon as the stream is admitted (or refused, as it would be), and the stream goes on under the page's grant.
 */
async function carried(context: WebRequestContext, pages: ReturnType<typeof pluginPagesFor>, page: NonNullable<ReturnType<typeof pluginPageRequest>>,
  follow: (page: StreamPage, out: StreamOut) => Promise<void>): Promise<void> {
  const { request, response } = context, name = request.headers[SHARED_STREAM_HEADER];
  if (name === undefined) { await follow(page, response); return; }
  const out = pages.streams.attach(name), held = page.held(), admitted = new Promise<void>(resolve => out.once("admitted", () => resolve()));
  // A window that turned away before this was answered may have named the stream before it had its place here.
  response.once("close", () => { if (!response.writableEnded) out.close(); });
  const work = follow(held, out).finally(() => { held.release(); out.close(); });
  await Promise.race([admitted, work]);
  // Past this the request is over; a stream that breaks off ends like any other, and its page reads again.
  work.catch(error => hostLog.error("web", "plugin_stream_failed", error));
  // No body: one nobody reads would hold the very connection this is to spare.
  response.writeHead(204).end();
}

/** Shared SSE loop for plugin page streams: checks page grant before every frame, collapses bursts to newest state, and cleans up on abort/close. */
async function pumpPluginPageSse(
  page: StreamPage,
  response: StreamOut,
  subscribe: (notify: () => void) => () => void,
  hasPending: () => boolean,
  writeNext: (write: (frame: AgentConversationBoardFrame | AgentRunStreamFrame) => Promise<void>, signal: AbortSignal) => Promise<boolean>,
): Promise<void> {
  await page.beforeEffect();
  // Given up while it was being admitted: nobody would be told of its end, so it is not begun.
  if (response.destroyed) return;
  const closed = new AbortController(), close = () => closed.abort();
  response.once("close", close);
  const signal = AbortSignal.any([page.signal, closed.signal]);
  let wake: (() => void) | undefined;
  const waitChange = () => new Promise<void>((resolve, reject) => {
    const abort = () => { wake = undefined; reject(signal.reason); };
    wake = () => { wake = undefined; signal.removeEventListener("abort", abort); resolve(); };
    signal.addEventListener("abort", abort, { once: true });
  });
  const writeFrame = async (value: AgentConversationBoardFrame | AgentRunStreamFrame) => {
    if (!response.write(sseFrame(value))) await once(response, "drain", { signal });
  };
  const stop = subscribe(() => { wake?.(); });
  try {
    response.writeHead(200, { "content-type": "text/event-stream", "cache-control": "no-store" });
    response.flushHeaders();
    for (;;) {
      signal.throwIfAborted();
      if (!hasPending()) await waitChange();
      await page.beforeEffect();
      signal.throwIfAborted();
      if (await writeNext(writeFrame, signal)) return;
    }
  } catch (error) {
    if (!signal.aborted) throw error;
  } finally {
    stop();
    response.removeListener("close", close);
    if (!response.destroyed) response.end();
  }
}

/**
 * A plugin page follows the task board of one of its own plugin's conversations (91-2T): the whole board each time it changes, no
 * faster than the page reads, so a slow page gets the newest board and nothing queued. The conversation must be this page's: same
 * project, plugin, installation and person. The page's grant is checked again before every frame; a revoked grant, a switched
 * account or a closed page ends the stream and lets go of the board. A board that could not be read is said once as `unreadable`,
 * never sent as an empty board. A board has no end: the stream lasts as long as the page follows it.
 */
export async function followPluginBoard(page: StreamPage, adapter: AgentRuntimeAdapter, session: AgentSessionRef, response: StreamOut,
  /** The background tasks on it as their owners read them now, and hearing that one of those owners changed. */
  jobs?: { shown(view: AgentConversationBoardView): Promise<AgentConversationBoardView>; changed(hear: (provider_id: string) => void): () => void }): Promise<void> {
  const boards = adapter.conversationBoard;
  if (!boards) throw new ActionError("actions.unavailable", "Runtime has no task board", { text_key: "common.error.unavailable" });
  if (!samePageOwner(page, (await adapter.readSession(session)).owner)) {
    throw new ActionError("actions.forbidden", "Conversation does not belong to the current plugin page", { text_key: "common.error.forbidden" });
  }
  let latest: AgentConversationBoardView | undefined, sent: AgentConversationBoardView | undefined, failed = false;
  await pumpPluginPageSse(
    page,
    response,
    notify => {
      const off = boards.observe(session, view => { latest = view; failed = false; notify(); }, () => { failed = true; notify(); });
      const offJobs = jobs?.changed(provider => { if (latest?.tasks.some(task => task.job?.action.provider_id === provider)) { sent = undefined; notify(); } });
      return () => { offJobs?.(); off(); };
    },
    () => latest !== sent || failed,
    async write => {
      if (failed) { failed = false; await write({ type: "unreadable" }); return false; }
      const current = latest!;
      sent = current;
      await write({ type: "view", view: await jobs?.shown(current) ?? current });
      return false;
    },
  );
}

/**
 * A plugin page adds a folder the person picked to its project, or makes one of its folders read-write (the 「改成可读写」 beside a
 * read-only refusal), or turns on reading the default directory's instruction files (the rules menu's 「确认」, batch12-design §3.4), through the
 * trusted Host workspace service only, after the person confirmed it in the shell's own dialog;
 * identity and permissions come from the bound page. Which folder the page shows is the page's own state (specs/shared-sources-and-surfaces
 * §4): there is no setting to select it here any more.
 */
export async function changePageWorkspace(context: WebRequestContext, project: LocalHostProjectReference | undefined,
  body: Record<string, unknown>, shown?: () => Promise<readonly string[]>): Promise<unknown> {
  const page = pluginPageRequest(context.request);
  if (!page || !project || page.project_id !== project.project_id || !context.request.headers["x-molis-context-page"])
    throw new ActionError("actions.forbidden", "Workspace changes require the current project page", { text_key: "common.error.forbidden" });
  if (!body || Object.keys(body).some(key => !["operation", "value", "expected_revision"].includes(key)) || !["add", "set_read_write", "read_instructions"].includes(String(body.operation))
    || typeof body.value !== "string" || !body.value.trim() || body.value.length > 4096) throw new ActionError("actions.input_invalid", "Invalid workspace change request", { text_key: "common.error.invalid" });
  // Making a folder read-write and turning on instruction reading are confirmed against the folders the shell read for its dialog: that
  // revision comes with the request and the change commits from it, so a change made elsewhere since is refused (`actions.conflict`, SYS-15-U9).
  // Adding a folder asks only about the path, so it commits from the revision read here.
  const confirmed = body.operation !== "add";
  if (confirmed ? typeof body.expected_revision !== "string" || !body.expected_revision : Object.hasOwn(body, "expected_revision"))
    throw new ActionError("actions.input_invalid", "Invalid workspace change request", { text_key: "common.error.invalid" });
  const expectedRevision = confirmed ? body.expected_revision as string : undefined;
  const beforeEffect = async () => {
    page.assertCurrent();
    if (shown && !hostSurfaceByManifestId(page.plugin_id) && !(await shown()).includes(page.plugin_id)) throw new ActionError("actions.plugin_disabled", "Plugin is disabled in this project", { text_key: "common.error.plugin-disabled" });
    page.assertCurrent();
  };
  const control = { signal: page.signal, beforeEffect, assert_authority_current: page.assertCurrent };
  const actions = bindLocalWebActions(context.localHost, project, ["projects:settings"]);
  // 「读取这个文件夹的说明文件」 on a page (Coding's rules menu): the person's own press turns reading on and confirms the current default directory
  // (batch12-design §3.2). Only on: turning it off is the project settings' switch.
  if (body.operation === "read_instructions") {
    if (body.value !== "on") throw new ActionError("actions.input_invalid", "Invalid workspace change request", { text_key: "common.error.invalid" });
    const after = await actions.invoke(projectDirectoryActions.setInstructions, { off: false, ...(expectedRevision ? { expected_revision: expectedRevision } : {}) }, control);
    return { instructions: after.instructions };
  }
  if (body.operation === "set_read_write") {
    // A folder that is not the project's is refused by `set_access` itself, under its own code.
    const workspaceId = body.value;
    await actions.invoke(projectDirectoryActions.setAccess, { workspace_id: workspaceId, access: "read_write", ...(expectedRevision ? { expected_revision: expectedRevision } : {}) }, control);
    return { workspace: { workspace_id: workspaceId } };
  }
  // The person adds it from what they see now: the revision is read in the same request, so a change in between is a conflict, not lost.
  const current = await actions.invoke(projectDirectoryActions.get, {}, control);
  const path = body.value.trim();
  const after = await actions.invoke(projectDirectoryActions.add, { workspace_path: path, expected_revision: current.revision }, control);
  const added = after.directories.find(item => !current.directories.some(before => before.workspace_id === item.workspace_id))
    ?? after.directories.find(item => item.canonical_path === path);
  return { workspace: { workspace_id: added?.workspace_id ?? null } };
}

/** A round belongs to a page when the session it ran in is the page's own: project, plugin, installation and person alike. */
async function requireOwnRun(page: StreamPage, adapter: AgentRuntimeAdapter, session: AgentSessionRef, run: AgentRunRef): Promise<void> {
  const held = await adapter.readSession(session);
  if (!samePageOwner(page, held.owner) || run.session_id !== session.session_id || !held.runs.some(entry => entry.run_id === run.run_id)) {
    throw new ActionError("actions.forbidden", "Run does not belong to the current plugin page", { text_key: "common.error.forbidden" });
  }
}

/**
 * A plugin page follows one round of its own plugin's session (91-2): the whole view first, then only what changed, no faster than the
 * page reads. The session must be this page's: same project, plugin, installation and person. The page's grant is checked again before
 * every frame; a revoked grant, a switched account or a closed page ends the stream without `end`. Nothing queues behind a slow page:
 * once it has read, the next frame carries everything since the last one it got. The stream ends with `end` once the round has ended.
 * `readable` gives each view as the page's reader sees it (`runReader`).
 */
export async function followPluginRun(page: StreamPage, adapter: AgentRuntimeAdapter, session: AgentSessionRef, run: AgentRunRef, response: StreamOut,
  readable: (view: AgentRunView) => AgentRunView = view => view): Promise<void> {
  await requireOwnRun(page, adapter, session, run);
  let latest: AgentRunView | undefined, sent: AgentRunView | undefined, shown: AgentRunView | undefined;
  await pumpPluginPageSse(
    page,
    response,
    notify => adapter.observe(run, view => { latest = view; notify(); }),
    () => latest !== sent,
    async (write, signal) => {
      const current = latest!, view = readable(current), next = shown ? agentRunPatch(shown, view) : { type: "view" as const, view };
      sent = current; shown = view;
      if (next) await write(next);
      // A restored ledger can prove the ending even when its separate display timestamp was lost.
      // A look the person asked for at its work goes on after that, and the page follows it here as well.
      if (isTerminalAgentPhase(current.phase) && current.second_look?.state !== "looking" && current.second_look?.deeper?.state !== "looking") {
        await page.beforeEffect();
        signal.throwIfAborted();
        if (latest !== sent) return false;
        response.write(sseFrame({ type: "end" }));
        return true;
      }
      return false;
    },
  );
}

/**
 * One picture a round of the page's own plugin took (`AgentRunView.pictures`), for the person at that page. It may show what they are signed in
 * to, so no action answers with it: only this read of an open page, held to the round's owner like `followPluginRun` and checked again once
 * the picture is read.
 */
export async function readPluginRunPicture(page: StreamPage, adapter: AgentRuntimeAdapter, session: AgentSessionRef, run: AgentRunRef, picture_id: string): Promise<{ media_type: string; data: string }> {
  await requireOwnRun(page, adapter, session, run);
  const picture = await adapter.readPicture?.(run, picture_id);
  if (!picture) throw new ActionError("actions.unavailable", "This runtime keeps no pictures", { text_key: "common.error.unavailable" });
  await page.beforeEffect();
  page.signal.throwIfAborted();
  return { media_type: picture.media_type, data: Buffer.from(picture.bytes).toString("base64") };
}

/**
 * Registers the Plugin Studio platform surface (`plugin-builder`) in `pluginPagesFor(home)` on first page open
 * so its framed UI client can call `plugin_builder.*` actions via the ONE action chain (`host.invokeAction` ->
 * `/api/host/plugin-page-actions`) and invoke the shell's real install sheet (`host.packageInstall`).
 *
 * Strictly scoped: the page may invoke ONLY `PLUGIN_STUDIO_PROVIDER_ID` (`system.plugin-studio`) actions,
 * and every call executes under the authenticated human caller (`request.person()`) with `beforeEffect` + `signal`.
 */
const registered = new WeakMap<object, { readonly release: () => void }>();

async function invokeStudioPageAction(localHost: HostActionClients, person: ActionCallContext, request: PageActionRequest): Promise<unknown> {
  const homeCaller = { ...person, project_id: null, signal: request.signal };
  const client = localHost.homeActionClient();
  if (request.mode === "availability") {
    const found = client.discoverOne
      ? await client.discoverOne(homeCaller, request.reference)
      : (await client.discover(homeCaller)).find(view => view.capability_id === request.reference.capability_id && view.provider.provider_id === PLUGIN_STUDIO_PROVIDER_ID);
    return found?.availability ?? { available: false, code: "actions.missing", reason: "Studio action not found", text_key: "common.error.not-found" };
  }
  await request.beforeEffect();
  return client.invoke(homeCaller, request.reference, request.input ?? {});
}

export function ensurePluginStudioPageActivation(homeDirectory: string, localHost: HostActionClients & HostProjects): void {
  if (registered.has(localHost)) return;
  const assertRunning = () => {
    if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Studio host closed", { text_key: "common.error.unavailable" });
  };
  const instance: PluginInstance = {
    install_id: PLUGIN_STUDIO_INSTALL_ID,
    installation_generation: randomUUID(),
  };
  const reader = platformSurfaceText(builderManifest);
  const withdrawText = reader ? registerPluginText(reader, { activation: instance, t: true }) : undefined;
  const invoke = async (request: PageActionRequest): Promise<unknown> => {
    assertRunning();
    const { reference } = request;
    if (!reference || reference.provider_id !== PLUGIN_STUDIO_PROVIDER_ID) {
      throw new ActionError("actions.forbidden", "Studio page may only call Studio actions", { text_key: "common.error.forbidden" });
    }
    const person = await request.person?.();
    if (!person) throw new ActionError("actions.forbidden", "Studio requires a person as the caller", { text_key: "workbench.plugin-studio.error.owner-only" });
    return invokeStudioPageAction(localHost, person, request);
  };
  const withdrawPages = pluginPagesFor(homeDirectory).connect({
    manifest: builderManifest,
    provider_id: PLUGIN_STUDIO_PROVIDER_ID,
    install_id: PLUGIN_STUDIO_INSTALL_ID,
    instance,
    project_id: null,
    actor_id: LOCAL_PERSON_ACTOR_ID,
    assertCurrent: assertRunning,
    invoke,
  });
  const release = () => {
    withdrawText?.();
    withdrawPages();
  };
  registered.set(localHost, { release });
}

export function releasePluginStudioPageActivation(localHost: HostActionClients & HostProjects): void {
  const entry = registered.get(localHost);
  if (!entry) return;
  registered.delete(localHost);
  entry.release();
}

/** The person this authenticated page request belongs to, as the Host's own local entry builds them, for the life of the page. */
const pagePerson = (context: WebRequestContext, project: LocalHostProjectReference | undefined, signal: AbortSignal): Promise<ActionCallContext> =>
  localWebActionContext(context.localHost, project, LOCAL_OWNER_PERMISSIONS, signal);

/** Resolve the same running stage half as rendering; the request names a surface, never an installation. */
async function stagePageSelection(context: WebRequestContext, project: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const mount = body.mount;
  if (mount === undefined) return undefined;
  if (!isRecord(mount)
    || Object.keys(mount).some(key => !["contribution_id", "surface", "target_slot_id"].includes(key)))
    throw new ActionError("actions.input_invalid", "Invalid stage mount", { text_key: "common.error.invalid" });
  const { contribution_id, surface, target_slot_id } = mount as Record<string, unknown>;
  const { localHost } = context;
  const pluginId = body.plugin_id;
  if (typeof pluginId !== "string") throw new ActionError("actions.input_invalid", "Missing or invalid plugin selection", { text_key: "workbench.plugin-page.error.choose-plugin" });
  if (target_slot_id === "workbench.settings") {
    const hostSurface = hostSurfaceByManifestId(pluginId);
    if (hostSurface) {
      const contribution = hostSurface.workbench?.contributions.find(item => item.descriptor.contribution_id === contribution_id
        && item.descriptor.kind === "settings-page"
        && item.descriptor.surfaces?.some(candidate => candidate.surface_id === surface && candidate.target_slot_id === "workbench.settings"));
      if (!contribution) throw new ActionError("actions.forbidden", "Settings contribution is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
      const settingsView = (hostSurface.manifest.ui.views ?? []).find(view => view.slot === "settings"
        && (view.contribution_id ?? hostSurface.manifest.plugin_uuid + "." + view.view_id) === contribution_id);
      const shelf = localHost.shelf;
      if (!shelf || shelf.manifest.plugin_uuid !== pluginId) throw new ActionError("actions.forbidden", "Settings installation is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
      return {
        view_id: settingsView?.view_id,
        install_id: shelf.record.install_id,
        installation_generation: shelf.record.installation_generation,
        project_id: null,
        assertCurrent: () => {
          if (localHost.lifecycle() !== "running" || !localHost.shelf?.installation(shelf.record.install_id)) {
            throw new ActionError("actions.plugin_unavailable", "Settings plugin is no longer available", { text_key: "common.error.plugin-unavailable" });
          }
        },
      };
    }
    const state = project && await localHost.withProject(project, runtime => runningProjectPluginState(runtime.store, project.project_id));
    const platform = state && projectPluginPlatform(state, pluginId);
    const manifest = platform?.supervisor.manifest(pluginId);
    const settings = manifest?.ui.views?.find(view => view.slot === "settings"
      && (view.contribution_id ?? pluginId + "." + view.view_id) === contribution_id);
    const selection = manifest && settings && runtimePanelView(platform, { manifest }, "settings", settings.view_id);
    if (!selection || !project || !settings || selection.mount.surface !== surface)
      throw new ActionError("actions.forbidden", "Settings installation is unavailable", { text_key: "workbench.plugin-page.error.settings-unavailable" });
    const { owner } = selection;
    if (body.producer !== undefined && body.producer !== owner.producer)
      throw new ActionError("actions.provider_changed", "Settings provider changed", { text_key: "workbench.plugin-page.error.changed" });
    return { view_id: settings.view_id, install_id: owner.install_id, installation_generation: owner.installation_generation,
      project_id: project.project_id, assertCurrent: owner.assertCurrent };
  }
  const state = project ? await localHost.withProject(project, runtime => runningProjectPluginState(runtime.store, project.project_id)) : null;
  const platform = state && projectPluginPlatform(state, pluginId);
  const stage = state && stageEntryFor(state, pluginId);
  const beside = target_slot_id === "workbench.side" ? "side" : target_slot_id === "workbench.home" ? "home" : undefined;
  const side = stage && beside && typeof body.view_id === "string" ? runtimePanelView(platform, stage, beside, body.view_id) : undefined;
  const owner = beside ? side?.owner : state && stage && runtimeStageOwner(state, stage).owner;
  if (side && side.mount.surface !== surface) throw new ActionError("actions.forbidden", "Stage mount no longer matches the active view", { text_key: "workbench.plugin-page.error.unavailable" });
  const mounted = owner?.view.descriptor.surfaces?.find(item => item.surface_id === surface && item.target_slot_id === target_slot_id);
  if (!owner || !mounted || owner.view.descriptor.contribution_id !== contribution_id)
    throw new ActionError("actions.forbidden", "Stage mount no longer matches the active view", { text_key: "workbench.plugin-page.error.unavailable" });
  owner.assertCurrent();
  if (body.producer !== undefined && body.producer !== owner.producer)
    throw new ActionError("actions.provider_changed", "Stage provider changed", { text_key: "workbench.plugin-page.error.changed" });
  return { ...pageMountSelection(owner, mounted, side && typeof body.view_id === "string" ? body.view_id : undefined),
    install_id: owner.install_id, installation_generation: owner.installation_generation,
    project_id: owner.scope === "home" ? null : project?.project_id ?? null, assertCurrent: owner.assertCurrent };
}

async function handlePluginPageStreamOrDirect(
  context: WebRequestContext,
  homeDirectory: string,
  pages: ReturnType<typeof pluginPagesFor>,
  project: LocalHostProjectReference | undefined,
  routes: { realtime: boolean; runStream: boolean; runPicture: boolean; boardStream: boolean; drafts: boolean; invalidate: RegExpExecArray | null },
): Promise<boolean> {
  const { request, response, url, localHost, serverOptions } = context;
  if (routes.realtime) {
    const page = pluginPageRequest(request), rooms = serverOptions.teamRealtime, id = url.searchParams.get("stream");
    if (!rooms || !page?.project_id || project?.project_id !== page.project_id || !id)
      throw new ActionError("actions.forbidden", "Realtime requires the current team project page", { text_key: "common.error.forbidden" });
    markSyncUnchanged(response);
    if (request.method === "GET") {
      await rooms.open(page, id, url.searchParams.get("room") ?? "", Number(url.searchParams.get("after")), response,
        lifetime => localHost.observeProjectActivity(project, lifetime));
    } else {
      sendLocalWebJson(response, 200, await rooms.send(page, id, await readLocalWebBody(request, 2 * 1024 * 1024)));
    }
    return true;
  }
  if (routes.runStream) {
    // A page follows a round of its own plugin's session: frames as they change, checked before each one (plugin-run-stream.ts).
    const page = pluginPageRequest(request);
    const runtime = url.searchParams.get("runtime"), session = url.searchParams.get("session"), run = url.searchParams.get("run");
    if (!page || (project?.project_id ?? null) !== page.project_id || !runtime || !session || !run)
      throw new ActionError("actions.forbidden", "Run stream requires the current plugin page", { text_key: "common.error.forbidden" });
    markSyncUnchanged(response);
    await context.agentReady();
    const reader = await runReader(localHost, homeDirectory, project);
    await carried(context, pages, page, (held, out) => followPluginRun(held, context.agentHost.adapter(runtime), { runtime_id: runtime, session_id: session }, { session_id: session, run_id: run }, out, reader));
    return true;
  }
  if (routes.runPicture) {
    const page = pluginPageRequest(request);
    const [runtime, session, run, picture] = ["runtime", "session", "run", "picture"].map(name => url.searchParams.get(name));
    if (!page || (project?.project_id ?? null) !== page.project_id || !runtime || !session || !run || !picture)
      throw new ActionError("actions.forbidden", "A round's picture requires the current plugin page", { text_key: "common.error.forbidden" });
    markSyncUnchanged(response);
    await context.agentReady();
    sendLocalWebJson(response, 200, await readPluginRunPicture(page, context.agentHost.adapter(runtime), { runtime_id: runtime, session_id: session }, { session_id: session, run_id: run }, picture));
    return true;
  }
  if (routes.boardStream) {
    // A page follows the task board of its own plugin's conversation: the whole board as it changes, checked before each frame (plugin-board-stream.ts).
    const page = pluginPageRequest(request);
    const runtime = url.searchParams.get("runtime"), session = url.searchParams.get("session");
    if (!page || (project?.project_id ?? null) !== page.project_id || !runtime || !session)
      throw new ActionError("actions.forbidden", "Board stream requires the current plugin page", { text_key: "common.error.forbidden" });
    markSyncUnchanged(response);
    await context.agentReady();
    const { project_id } = page, scene = project_id === null ? undefined : context.agentHost.dispatches({ ...page, project_id });
    await carried(context, pages, page, (held, out) => followPluginBoard(held, context.agentHost.adapter(runtime), { runtime_id: runtime, session_id: session }, out, scene && { shown: view => scene.withJobs(view),
      changed: hear => pluginPagesFor(homeDirectory).events.raised(({ owner }) => { if (owner.partition_id === project_id) hear(owner.provider_id); }) }));
    return true;
  }
  if (routes.drafts) {
    const page = pluginPageRequest(request);
    if (!page || !request.headers["x-molis-context-page"] || (project?.project_id ?? null) !== page.project_id)
      throw new ActionError("actions.forbidden", "Draft access requires the current plugin page", { text_key: "common.error.forbidden" });
    const input = await readLocalWebBody(request, TEAM_PAGE_DRAFT_BODY_BYTES);
    await page.beforeEffect();
    sendLocalWebJson(response, 200, teamPageDraft(homeDirectory, page, input));
    return true;
  }
  if (routes.invalidate) {
    const page = pluginPageRequest(request);
    if (!page || page.plugin_id !== routes.invalidate[1]) throw new ActionError("actions.forbidden", "Refresh requires a page of the requesting plugin", { text_key: "common.error.forbidden" });
    const target = await readLocalWebBody(request);
    await page.beforeEffect();
    page.checkRefresh(undefined);
    pages.events.invalidate(page.refreshOwner, target, page.origin_page);
    markSyncUnchanged(response);
    sendLocalWebJson(response, 200, {});
    return true;
  }
  return false;
}

async function handlePluginPageOpen(
  context: WebRequestContext,
  homeDirectory: string,
  pages: ReturnType<typeof pluginPagesFor>,
  project: LocalHostProjectReference | undefined,
  body: Record<string, unknown>,
  shown?: () => Promise<readonly string[]>,
): Promise<void> {
  const { response, localHost } = context;
  if (!body || Object.keys(body).some(key => !["plugin_id", "mount", "producer", "view_id"].includes(key)) || typeof body.plugin_id !== "string"
    || body.view_id !== undefined && typeof body.view_id !== "string"
    || body.producer !== undefined && (typeof body.producer !== "string" || body.mount === undefined))
    throw new ActionError("actions.input_invalid", "Missing or invalid plugin selection", { text_key: "workbench.plugin-page.error.choose-plugin" });
  // A platform surface is in every project, so its page has no shown-list key.
  if (body.plugin_id === BUILDER_PLUGIN_ID) ensurePluginStudioPageActivation(homeDirectory, localHost);
  if (body.plugin_id === localHost.shelf?.manifest.plugin_uuid) await localHost.shelf.ready();
  const pluginId = body.plugin_id;
  const settingsMount = isRecord(body.mount) && body.mount.target_slot_id === "workbench.settings";
  const assertScope = async (readShown = shown) => {
    if (readShown && !hostSurfaceByManifestId(pluginId) && !(await readShown()).includes(pluginId))
      throw actionErrorFromAvailability(project ? pluginOffHere(homeDirectory, project.project_id, pluginId) : DISABLED_IN_PROJECT);
  };
  if (settingsMount && project) {
    await assertScope();
    await localHost.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, project);
  }
  const selected = await stagePageSelection(context, project, body);
  await assertScope();
  if (project && !settingsMount) await localHost.inspectActions({ actor_id: LOCAL_PERSON_ACTOR_ID, project_id: project.project_id, permissions: [], audience: "user", principal: { kind: "human", entry: "workbench" } }, project);
  await assertScope();
  markSyncUnchanged(response);
  sendLocalWebJson(response, 200, { ...pages.open(body.plugin_id, project?.project_id ?? null, LOCAL_PERSON_ACTOR_ID, assertScope, selected, body.view_id),
    ...(project && versionStaysOpen(context.serverOptions.homeDirectory, body.plugin_id, project.project_id) ? { version_notice: true } : {}) });
}

/** Only the trusted shell calls this, after the owner transport checks. It never hands the returned id to plugin JavaScript. */
export async function handlePluginPageHttp(context: WebRequestContext, project?: LocalHostProjectReference,
  shown?: () => Promise<readonly string[]>): Promise<boolean> {
  const { request, response, url, serverOptions } = context;
  if (url.pathname === "/api/ui/locales") { await handlePageLocales(context, project?.project_id ?? null, shown); return true; }
  const invalidate = request.method === "POST" ? /^\/api\/plugins\/([^/]+)\/invalidate$/u.exec(url.pathname) : null;
  const close = /^\/api\/host\/plugin-pages\/([^/]+)$/u.exec(url.pathname);
  const realtime = url.pathname === "/api/host/plugin-realtime" && (request.method === "GET" || request.method === "POST");
  const runStream = url.pathname === "/api/host/plugin-run-stream" && request.method === "GET";
  const runPicture = url.pathname === PLUGIN_RUN_PICTURE_PATH && request.method === "GET";
  const boardStream = url.pathname === "/api/host/plugin-board-stream" && request.method === "GET";
  const sharedStreams = url.pathname === "/api/host/plugin-streams" && (request.method === "GET" || request.method === "POST");
  const action = url.pathname === "/api/host/plugin-page-actions" && request.method === "POST";
  const drafts = url.pathname === "/api/host/plugin-page-drafts" && request.method === "POST";
  const files = url.pathname === "/api/host/plugin-page-files" && request.method === "POST";
  const check = url.pathname === "/api/host/plugin-page-check" && request.method === "POST";
  const workspace = url.pathname === "/api/host/plugin-page-workspaces" && request.method === "POST";
  const slot = url.pathname === "/api/host/plugin-page-slot" && request.method === "POST";
  const need = url.pathname === "/api/host/plugin-page-connection" && request.method === "POST";
  const letter = url.pathname === "/api/host/plugin-page-letter" && request.method === "POST";
  const install = url.pathname === "/api/host/plugin-page-install" && request.method === "POST";
  const sending = url.pathname === "/api/host/plugin-page-send" && request.method === "POST";
  const granting = url.pathname === "/api/host/plugin-page-grant" && request.method === "POST";
  if (!realtime && !runStream && !runPicture && !boardStream && !sharedStreams && !drafts && !invalidate && !install && !slot && !need && !letter && !sending && !granting && !workspace && !files && !action && !check && !(url.pathname === "/api/host/plugin-pages" && request.method === "POST") && !(close && request.method === "DELETE")) return false;
  try {
    if (!serverOptions.homeDirectory) throw new ActionError("actions.unavailable", "Plugin pages require a Home", { text_key: "common.error.unavailable" });
    const pages = pluginPagesFor(serverOptions.homeDirectory);
    if (sharedStreams) {
      // The window's own, never a page's: what it carries is each page's to ask for.
      if (!webManagementAuthenticated(request) || request.headers["x-molis-plugin-page"] !== undefined || request.headers["x-molis-context-page"] !== undefined)
        throw new ActionError("actions.forbidden", "Shared streams belong to the workbench", { text_key: "common.error.forbidden" });
      markSyncUnchanged(response);
      if (request.method === "GET") { pages.streams.open(response); return true; }
      const body = await readLocalWebBody(request);
      pages.streams.drop(body.id, body.drop);
      sendLocalWebJson(response, 200, {});
      return true;
    }
    if (await handlePluginPageStreamOrDirect(context, serverOptions.homeDirectory, pages, project, { realtime, runStream, runPicture, boardStream, drafts, invalidate })) return true;
    // A package rides in the install sheet's preview (as large as the settings door takes one); every other body is small.
    const body = await readLocalWebBody(request, ...(install ? [PAGE_INSTALL_MAX_BYTES] : []));
    if (install) {
      try { sendLocalWebJson(response, 200, await pagePackageInstall(context, project, body)); }
      catch (error) {
        respondLocalWebRefusal({ respond: (status, refusal) => {
          const phase = refusal.details?.install_phase === "start" ? "start" : body.operation === "confirm" ? "install" : "check";
          writeLocalJson(response, status, { ...refusal, details: { ...refusal.details, install_phase: phase } });
        } }, error);
      }
      return true;
    }
    if (sending) { sendLocalWebJson(response, 200, await pageSendCard(context, project, body)); return true; }
    if (granting) { sendLocalWebJson(response, 200, await pageGrantCard(context, project, body)); return true; }
    if (need) { sendLocalWebJson(response, 200, await pageConnectionNeed(context, project, body)); return true; }
    if (slot) { sendLocalWebJson(response, 200, await pageConnectionSlot(context, project, body)); return true; }
    if (letter) { sendLocalWebJson(response, 200, await pageLetter(context, project, body)); return true; }
    if (close) {
      if (!body || Object.keys(body).some(key => key !== "closing")) throw new ActionError("actions.input_invalid", "Invalid plugin page close request", { text_key: "common.error.invalid" });
      await pages.finish(close[1]!, body.closing as { reference: ActionReference; input: unknown } | undefined);
      if (body.closing === undefined) markSyncUnchanged(response);
      sendLocalWebJson(response, 200, { closed: true }); return true;
    }
    if (workspace) { sendLocalWebJson(response, 200, await changePageWorkspace(context, project, body, shown)); return true; }
    if (check) {
      const page = pluginPageRequest(request);
      if (!page || !body || Object.keys(body).some(key => !["object_surface", "refresh_activation", "refresh_source"].includes(key))) throw new ActionError("actions.forbidden", "Page check requires the current plugin page", { text_key: "common.error.forbidden" });
      await page.beforeEffect();
      if (body.refresh_activation !== undefined) {
        if (page.refreshOwner.generation !== body.refresh_activation)
          throw new ActionError("actions.forbidden", "Plugin page authority changed", { text_key: "workbench.plugin-page.error.access" });
        page.checkRefresh(body.refresh_source);
      }
      if (body.object_surface !== undefined) {
        if (typeof body.object_surface !== "string") throw new ActionError("actions.input_invalid", "Invalid object surface", { text_key: "common.error.invalid" });
        page.objectPresentation(body.object_surface);
      }
      markSyncUnchanged(response);
      sendLocalWebJson(response, 200, { current: true }); return true;
    }
    if (files) {
      const page = pluginPageRequest(request), invalid = () => new ActionError("actions.input_invalid", "Invalid page file request", { text_key: "common.error.invalid" });
      if (!page) {
        // The desktop shell has no page session: with its two credentials it takes what a page registered below (S-14).
        if (request.headers[WEB_PAGE_SESSION_HEADER] !== undefined || serverOptions.isNativeAccountRequest?.(request) !== true)
          throw new ActionError("actions.forbidden", "File access requires the current plugin page", { text_key: "common.error.forbidden" });
        if (!body || Object.keys(body).some(key => !["page_id", "operation", "paths"].includes(key))) throw invalid();
        await pages.takeFiles({ page_id: body.page_id, project_id: project?.project_id ?? null, operation: body.operation, paths: body.paths }, () => serverOptions.assertAccountCurrent?.(), paths => {
          markSyncUnchanged(response);
          sendLocalWebJson(response, 200, { paths });
        });
        return true;
      }
      if (!body || Object.keys(body).some(key => key !== "paths" && key !== "operation") || !Array.isArray(body.paths)) throw invalid();
      if (body.operation !== undefined) {
        await page.handOverFiles(body.operation, body.paths);
        markSyncUnchanged(response);
        sendLocalWebJson(response, 200, {}); return true;
      }
      const paths = await page.resolveFiles(body.paths); page.assertCurrent();
      markSyncUnchanged(response);
      sendLocalWebJson(response, 200, { paths }); return true;
    }
    if (action) {
      const page = pluginPageRequest(request);
      if (!page) throw new ActionError("actions.forbidden", "Action invocation requires the current plugin page", { text_key: "common.error.forbidden" });
      const availability = body?.mode === "availability";
      const keys = availability ? ["mode", "reference"] : ["reference", "input"];
      if (!isRecord(body) || Object.keys(body).some(key => !keys.includes(key)) || availability && !body.reference)
        throw new ActionError("actions.input_invalid", "Invalid page action request", { text_key: "common.error.invalid" });
      const beforeBackgroundEffect = async () => {
        if (shown && !hostSurfaceByManifestId(page.plugin_id) && !(await shown()).includes(page.plugin_id)) throw new ActionError("actions.plugin_disabled", "Plugin is disabled in this project", { text_key: "common.error.plugin-disabled" });
      };
      const beforeEffect = async () => { page.assertCurrent(); await page.beforeEffect(beforeBackgroundEffect); };
      // The person is the one this authenticated request belongs to, in the project the page was opened in and no other.
      const person = (project?.project_id ?? null) === page.project_id
        ? () => pagePerson(context, project, page.signal) : undefined;
      const context_reader = pageContextReader(request, url, {
        titleOf: target => isPluginPageUrl(target, page.plugin_id) ? page.plugin_name : null,
        fallbackPage: () => ({
          url: page.project_id
            ? `/projects/${encodeURIComponent(page.project_id)}/plugins/${encodeURIComponent(page.plugin_id)}`
            : `/plugins/${encodeURIComponent(page.plugin_id)}`,
          title: page.plugin_name,
          provenance: "host_snapshot",
        }),
        ...(page.project_id ? {
          workspace: () => projectWorkspaceContext(context.composition.withCatalog, serverOptions.homeDirectory, page.project_id),
        } : {}),
      });
      const control = { project_id: page.project_id, pressed: page.pressed, signal: page.signal, assertCurrent: page.assertCurrent, beforeEffect, beforeBackgroundEffect, ...(person ? { person } : {}), ...(context_reader ? { context_reader } : {}) };
      const result = await page.invoke({ ...control, reference: body.reference as ActionReference, input: body.input, changedNothing: () => markSyncUnchanged(response), ...(availability ? { mode: "availability" } : {}) });
      if (availability) markSyncUnchanged(response);
      sendLocalWebJson(response, 200, result); return true;
    }
    await handlePluginPageOpen(context, serverOptions.homeDirectory, pages, project, body, shown);
  } catch (error) {
    if (response.headersSent || response.destroyed) return true;
    sendLocalWebRefusal(response, error);
  }
  return true;
}
