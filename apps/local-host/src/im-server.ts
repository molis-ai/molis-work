import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { ActionError, defineErrorCodes, type ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import type { DiscussionFound, DiscussionStretch, ImExcerptOrigin } from "@molis-ai/molis-work-contracts/services/im";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { captureWebSessionAuthority, hostLog, readWorkbenchText } from "@molis-ai/molis-work-host-base";
import {
  createLocalCollabService, createServerRequestHandler, ImError,
  type ContinuityService, type DiscussionMessagePart, type Identity, type ImDomain, type ImRequest, type ImSession, type ServerOptions,
} from "@molis-ai/molis-work-module-local-collab";
import { actionErrorKind, actionHttpStatus, isRecord, untilAborted } from "@molis-ai/molis-work-plugin-sdk";
import type { CloudImClient } from "./cloud-im-client.js";
import { cloudImHttp } from "./cloud-im-http.js";
import type { DiscussionMessageAt } from "./discussion-actions.js";
import { DISCUSSION_HOME_STORE } from "./home-plugin-store.js";
import { tellDiscussions } from "./notifications/platform-notices.js";
import { platformChanged } from "./platform-sync-catalog.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { HostHomeParts } from "./project-host-ports.js";
import { confirmPositionOffer, positionOfferScope } from "./surface-home-http.js";
import {
  needsPositionWindow, positionCorrection, positionOfferIntent, positionRecovery,
  takePositionOffer, withPositionOfferWindow,
} from "./surface-position-offers.js";
import { discussionSurfaceRequest } from "./surface-project-read.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal } from "./web-http.js";
import { continuityLocales } from "./ui-text-provider.js";

export { DISCUSSION_HOME_STORE } from "./home-plugin-store.js";

export type DiscussionProjectLookup = (id: string) => Promise<{ id: string; title: string; reference?: LocalHostProjectReference } | null>;
type DiscussionParts = { message_id: string; part: "message" | "quote" | "share"; expanded?: true };
/** Whose words: some of a message, or ones not sent yet, by the object they came from. */
type DiscussionSources = { excerpts: (DiscussionMessagePart & { excerpt: number })[] } | { subjects: ActionSubject[] };
type DiscussionIntent = {
  views: DiscussionParts[];
  click?: { owner_plugin_id: string; target: Record<string, unknown> };
  offer?: NonNullable<ReturnType<typeof positionOfferIntent>>;
  correction?: NonNullable<ReturnType<typeof positionCorrection>>;
  recovery?: ReturnType<typeof positionRecovery>;
};

const imErrors = defineErrorCodes("im", { stopping: "unavailable" });
const serverErrors = defineErrorCodes("im.server", { host_denied: "forbidden", catalog_unavailable: "internal" });
const discussionDenied = () => new ActionError("actions.forbidden", "Discussion subjects require the local project owner", { text_key: "workbench.im.error.owner-required" });
const discussionInvalid = () => new ActionError("actions.input_invalid", "Invalid discussion subject request", { text_key: "common.error.invalid" });
const DISCUSSION_ID = /^[A-Za-z0-9_-]{1,128}$/u;

function discussionInputOf(body: Record<string, unknown>): DiscussionIntent {
  const { views, click } = body;
  const offer = positionOfferIntent(body.offer);
  const correction = positionCorrection(body.correct);
  const recovery = positionRecovery(body.recovery);
  if (Object.keys(body).some(key => !["views", "click", "offer", "correct", "recovery"].includes(key)) || !Array.isArray(views) || !views.length || views.length > 6
    || (offer || correction || recovery) && views.length !== 1 || [click, offer ?? undefined, correction ?? undefined, recovery].filter(value => value !== undefined).length > 1) throw discussionInvalid();
  const selected = views.map((view): DiscussionParts => {
    if (!discussionPart(view) || view.expanded !== undefined && view.expanded !== true
      || Object.keys(view).some(key => key !== "message_id" && key !== "part" && key !== "expanded")) throw discussionInvalid();
    return { message_id: view.message_id, part: view.part, ...(view.expanded ? { expanded: true } : {}) };
  });
  if (new Set(selected.map(view => `${view.message_id}/${view.part}`)).size !== selected.length) throw discussionInvalid();
  if (click === undefined) return { views: selected, ...(offer ? { offer } : {}), ...(correction ? { correction } : {}), ...(recovery ? { recovery } : {}) };
  if (views.length !== 1 || !isRecord(click) || Object.keys(click).length !== 2
    || typeof click.owner_plugin_id !== "string" || !isRecord(click.target)) throw discussionInvalid();
  return { views: selected, click: { owner_plugin_id: click.owner_plugin_id, target: click.target } };
}

const discussionPart = (view: unknown): view is Record<string, unknown> & Pick<DiscussionParts, "message_id" | "part"> => isRecord(view)
  && typeof view.message_id === "string" && DISCUSSION_ID.test(view.message_id) && (view.part === "message" || view.part === "quote" || view.part === "share");

/** As many as fit the request: a draft has no limit of its own. */
function askedSubjects(asked: unknown): ActionSubject[] {
  if (!Array.isArray(asked) || !asked.length) throw discussionInvalid();
  return asked.map(subject => {
    if (!isRecord(subject) || Object.keys(subject).length !== 2 || typeof subject.kind !== "string" || !subject.kind || subject.kind.length > 200
      || typeof subject.id !== "string" || !subject.id || subject.id.length > 512) throw discussionInvalid();
    return { kind: subject.kind, id: subject.id };
  });
}

/** Where quoted words came from is asked alone, never beside the objects of a message. */
function discussionSourcesOf(body: Record<string, unknown>): DiscussionSources | undefined {
  if (body.excerpts === undefined && body.sources === undefined) return undefined;
  if (Object.keys(body).length !== 1) throw discussionInvalid();
  if (body.sources !== undefined) return { subjects: askedSubjects(body.sources) };
  const asked = body.excerpts;
  if (!Array.isArray(asked) || !asked.length) throw discussionInvalid();
  return { excerpts: asked.map(view => {
    if (!discussionPart(view) || Object.keys(view).length !== 3 || !Number.isSafeInteger(view.excerpt) || Number(view.excerpt) < 0) throw discussionInvalid();
    return { message_id: view.message_id, part: view.part, excerpt: Number(view.excerpt) };
  }) };
}

/** All this is asked before a message is written: whatever fails here, it did not go out and can be sent again, which is said as such. */
const notSent = (error: unknown) => error instanceof ImError || error instanceof ActionError && (error.recovery || actionHttpStatus(error) < 500) ? error
  : new ActionError(error instanceof ActionError ? error.code : "actions.execution_failed", "What the message brings along was not read", { kind: actionErrorKind(error), text_key: "workbench.im.error.brought-unread", recovery: "retry", cause: error });

export function discussionSurfaces(
  host: HostHomeParts,
  projectFor: DiscussionProjectLookup,
  identity: Identity,
  continuity: ContinuityService,
  im: ImDomain,
  authenticated: () => boolean,
  input: ImRequest,
) {
  const { request, response, url } = input;
  const workbenchCurrent = captureWebSessionAuthority();
  const webCurrent = () => {
    if (pluginPageRequest(request) || !authenticated()) throw discussionDenied();
    workbenchCurrent();
  };
  const ownerCurrent = (projectId: string, session: ImSession) => {
    webCurrent();
    const original = identity.session(request);
    if (original?.id !== session.id || original.member_id !== session.member_id || !session.member_id
      || continuity.projectOwner(projectId)?.id !== session.member_id) throw discussionDenied();
    if (identity.roleOf(projectId, session.member_id) !== "owner") throw discussionDenied();
    return session.member_id;
  };
  const referenceFor = async (projectId: string, current: () => void) => {
    current();
    const project = await projectFor(projectId);
    current();
    if (project?.reference?.project_id !== projectId) throw discussionDenied();
    return project.reference;
  };
  const waited = async <Result>(use: (signal: AbortSignal) => Promise<Result>) => {
    const controller = new AbortController();
    const stop = () => { if (!response.writableEnded) controller.abort(new ActionError("actions.cancelled", "Discussion request ended", { text_key: "common.error.cancelled" })); };
    response.once("close", stop);
    try { stopIfGone(); return await use(controller.signal); }
    finally { response.off("close", stop); }
    function stopIfGone() { if (request.aborted || response.destroyed) stop(); controller.signal.throwIfAborted(); }
  };
  const match = /^\/im\/api\/rooms\/([A-Za-z0-9_-]{1,128})\/surfaces$/u.exec(url.pathname);
  if (!match) {
    const authorizeSubjects: ImRequest["authorizeSubjects"] = (projectId, session, { subjects, sources }, assertRoom) => waited(async signal => {
      try {
        const current = () => {
          signal.throwIfAborted();
          if (request.aborted || response.destroyed) throw new ActionError("actions.cancelled", "Discussion request ended", { text_key: "common.error.cancelled" });
          ownerCurrent(projectId, session); assertRoom();
        };
        const reference = await referenceFor(projectId, current);
        const proofs = [current];
        if (subjects.length) {
          const groups = [{ subjects, expanded: true as const }];
          const proved = await host.surfacePosition(reference, discussionSurfaceRequest(groups), "", signal, current,
            position => position.assertReadable(subjects), groups);
          if (!proved) throw discussionDenied();
          proofs.push(proved);
        }
        if (sources.length) {
          const read = await host.surfaceSources(reference, sources, signal, current);
          if (!read) throw discussionDenied();
          if (read.sources.some(({ state }) => state === "gone" || state === "none")) throw new ActionError("actions.subject_unavailable", "Where the quoted words came from cannot be read", { text_key: "workbench.im.error.excerpt-source" });
          if (read.sources.some(({ state }) => state !== "read")) throw new ActionError("actions.timeout", "Where the quoted words came from was not read in time", { text_key: "workbench.im.error.brought-unread", recovery: "retry" });
          proofs.push(read.current);
        }
        const proved = () => { for (const proof of proofs) proof(); };
        proved();
        return proved;
      } catch (error) { throw notSent(error); }
    });
    return im.handleImRequest({ ...input, ...(authenticated() && !pluginPageRequest(request) ? { authorizeSubjects } : {}) });
  }
  return waited(async signal => {
    try {
      webCurrent();
      if (request.method !== "POST" || !input.session?.member_id) throw discussionDenied();
      const { session } = input, room = match[1]!, member = identity.requireMember(session);
      const project = im.discussionProject(room, member.id);
      ownerCurrent(project, session);
      const body = await readLocalWebBody(request, 24_000);
      const roomCurrent = () => {
        ownerCurrent(project, session);
        if (im.discussionProject(room, member.id) !== project) throw discussionDenied();
      };
      if (Object.keys(body).length === 1 && typeof body.query === "string") {
        const query = body.query.trim();
        if (!query) throw discussionInvalid();
        const reference = await referenceFor(project, roomCurrent);
        const found = await host.surfaceSearch(reference, query, signal, roomCurrent);
        roomCurrent();
        if (!found) throw discussionDenied();
        sendLocalWebJson(response, 200, found);
        return true;
      }
      // What a draft brings along, or is about to: the same proof as sending it, and what each is called now.
      if (body.objects !== undefined) {
        if (Object.keys(body).length !== 1) throw discussionInvalid();
        const subjects = askedSubjects(body.objects), reference = await referenceFor(project, roomCurrent);
        const items = await host.surfaceNames(reference, subjects, signal, roomCurrent);
        roomCurrent();
        if (!items) throw discussionDenied();
        sendLocalWebJson(response, 200, { items });
        return true;
      }
      const words = discussionSourcesOf(body);
      if (words) {
        const reference = await referenceFor(project, roomCurrent);
        const held = "excerpts" in words ? im.discussionReferences(project, room, session, words.excerpts) : null;
        const subjects = held?.subjects.map(([subject]) => subject) ?? ("subjects" in words ? words.subjects : []);
        const read = await host.surfaceSources(reference, subjects.flatMap(subject => subject ?? []), signal, () => { roomCurrent(); held?.assertCurrent(); });
        if (!read) throw discussionDenied();
        read.current();
        const answers = read.sources.values();
        // A kind nobody reads any more is still a source that was named.
        const sources = subjects.map((subject): ImExcerptOrigin => {
          const answer = subject && answers.next().value;
          return !answer ? { state: "none" } : held && answer.state === "none" ? { state: "gone" } : answer;
        });
        sendLocalWebJson(response, 200, { sources });
        return true;
      }
      const intent = discussionInputOf(body);
      const [source] = intent.views, scope = positionOfferScope(project, "discussion", room, source!.message_id, source!.part, session.id, member.id);
      if (intent.offer) {
        roomCurrent();
        const claimed = takePositionOffer(scope, intent.offer);
        if (!claimed) { sendLocalWebJson(response, 200, { closed: true }); return true; }
        try {
          const reference = await referenceFor(project, roomCurrent);
          if (!await confirmPositionOffer(host, reference, signal, roomCurrent, claimed, response)) throw discussionDenied();
          return true;
        } finally { claimed.window.close(); }
      }
      const reference = await referenceFor(project, roomCurrent);
      const retained = im.discussionReferences(project, room, session, intent.views);
      const current = () => { roomCurrent(); retained.assertCurrent(); };
      const groups = intent.views.map((view, index) => ({ subjects: retained.subjects[index]!, expanded: view.expanded }));
      const sent = await withPositionOfferWindow(scope, needsPositionWindow(intent.click?.target.kind), window =>
        host.surfacePosition(reference, discussionSurfaceRequest(groups), "/projects/" + encodeURIComponent(project), signal, current, async position => {
          const value = intent.correction ? await position.correct(intent.correction) : intent.click ? await position.open(intent.click.owner_plugin_id, intent.click.target, 0,
            window && { window, source: () => ({ current: retained.assertCurrent }) }) : await position.display(intent.recovery);
          position.current();
          sendLocalWebJson(response, 200, value);
          return true;
        }, groups, window));
      if (!sent) throw discussionDenied();
    } catch (error) {
      if (!(error instanceof ActionError)) throw error;
      if (!response.destroyed) sendLocalWebRefusal(response, error);
    }
    return true;
  });
}

/** Who is signed in to the workbench. `own`: the Home is this account's alone; the device's Home is shared by whoever signs in there. */
export interface DiscussionAccount { name(): string | undefined; readonly own: boolean }

/** How long reading a discussion in place waits for what its own server has of it. */
const HISTORY_WAIT_MS = 3_000;

/** Only the IM surface is mounted here; the shared server owns identity and transport. */
export function createLocalImServer(
  homeDirectory: string,
  projectFor?: DiscussionProjectLookup,
  localHost?: HostHomeParts,
  cloud?: CloudImClient,
  teamSpace = false,
  account?: DiscussionAccount,
) {
  let resources: ReturnType<typeof initialize> | null = null;
  let stopping = false;

  function initialize() {
    // The standalone launcher takes an explicit --state; use this directory to share state.
    const collab = createLocalCollabService({
      directory: join(homeDirectory, DISCUSSION_HOME_STORE.path),
      actions: () => {
        throw new Error("The local IM mount does not expose project continuity actions");
      },
    });
    try {
      const tell = () => {
        try { tellDiscussions(homeDirectory, collab.im.unreadByOwners()); }
        catch (error) { hostLog.warn("notifications", "discussion_not_told", error); }
      };
      const unlisten = collab.events.onNotify(() => {
        for (const project of collab.im.changedProjects()) platformChanged(homeDirectory, "discussion", project);
        tell();
      });
      tell();
      return { collab, unlisten, options: { ...collab.serverOptions(), locales: continuityLocales } };
    } catch (error) { collab.close(); throw error; }
  }

  return {
    async handle(request: IncomingMessage, response: ServerResponse, url: URL, listeningOrigin: string, authenticated: () => boolean = () => false): Promise<boolean> {
      if (projectFor && url.pathname.includes("/api/cloud-im")) {
        const permitted = authenticated() && !pluginPageRequest(request) && !stopping;
        if (await cloudImHttp(cloud, projectFor, permitted, request, response, url)) return true;
      }
      const connect = url.pathname.match(/^\/projects\/([^/]+)\/api\/im\/connect$/);
      if (!connect && url.pathname !== "/im" && !url.pathname.startsWith("/im/")) return false;
      if (teamSpace && (connect || url.pathname.startsWith("/im/api"))) {
        sendLocalWebRefusal(response, new ActionError("actions.forbidden", "Local discussion is disabled in team spaces", { text_key: "common.error.forbidden" }));
        return true;
      }
      if (stopping) {
        sendLocalWebRefusal(response, imErrors.stopping("Discussion service is stopping", { key: "common.error.service-stopping" }));
        return true;
      }
      const host = request.headers.host;
      let origin: string;
      try {
        const address = new URL(`http://${host ?? ""}`), listening = new URL(listeningOrigin);
        if (!host || host !== address.host || !isLoopbackHostname(address.hostname)
          || (address.port || "80") !== (listening.port || "80")) throw new Error("host mismatch");
        origin = address.origin;
      } catch {
        sendLocalWebRefusal(response, serverErrors.host_denied("Discussion request host mismatch", { key: "common.error.forbidden" }));
        return true;
      }
      const current = resources ??= initialize();
      // The caller has already verified the local control token and Origin. This
      // operator bridge is unavailable on the shared/public Server transport.
      if (connect) {
        try {
          if (request.method !== "POST" || !projectFor) throw new ActionError("actions.forbidden", "Discussion connection is not allowed on this route", { text_key: "common.error.forbidden" });
          let project: { id: string; title: string } | null;
          // A catalog that cannot be read is the service's failure (written where it was read), not a project the caller may not join.
          try { project = await projectFor(decodeURIComponent(connect[1]!)); }
          catch {
            sendLocalWebRefusal(response, serverErrors.catalog_unavailable("Discussion project catalog unavailable", { key: "common.error.internal" }));
            return true;
          }
          if (!project) throw new ActionError("actions.forbidden", "Discussion project not found", { text_key: "common.error.not-found" });
          const { identity, continuity } = current.collab;
          let session = identity.session(request);
          const stored = continuity.projectOwner(project.id), owners = continuity.projectOwners(), name = account?.name()?.trim();
          // Possession of the host control token authorizes this local operator, who is the persisted owner of this project or, when
          // nobody has opened its discussion yet, of this Home's first one. The first of all goes by the name of the account signed in.
          // No browser-supplied ID/name is accepted.
          const operator = stored ?? owners.find(owner => owner.id === session?.member_id) ?? owners[0]
            ?? (name ? identity.createMember(name) : null);
          // Signed in, the person is known, whoever this browser's discussion session was for.
          if (operator && session?.member_id !== operator.id && (name || !session?.member_id)) {
            const { code } = identity.code("bootstrap", operator.id);
            session = identity.connect({ code, display_name: operator.display_name, device_label: readWorkbenchText("workbench.discussion.local-device-label") }, request, response, false);
          }
          if (session?.member_id) {
            const member = identity.requireMember(session);
            if (account?.own && name && member.display_name !== name) identity.name(session, name);
            if (!stored) {
              // This Home has its owner: another member's session, such as an invited colleague's, does not become a second one.
              if (operator && operator.id !== member.id) throw new ImError("im.identity.forbidden", "Session does not belong to this Home's owner", 403, { text_key: "workbench.local-collab.error.project-denied" });
              continuity.registerProject({ id: project.id, title: project.title, item_ids: [], artifacts: [] }, member.id);
            }
            identity.access(session, project.id);
            if (stored) continuity.syncProjectTitle(project);
          }
          // Signed in to no account, in a Home where nobody has opened a discussion yet, the person still needs the normal name form.
          response.writeHead(200, { "content-type": "application/json", "cache-control": "no-store" });
          response.end(JSON.stringify({ ok: true }));
        } catch (error) {
          sendLocalWebRefusal(response, error instanceof ImError
            ? new ActionError(error.code, "Discussion connection refused", { kind: "forbidden", text_key: error.text_key ?? "common.error.forbidden", cause: error })
            : error);
        }
        return true;
      }
      // A per-request closure supports local aliases without sharing mutable Origin state.
      const im = current.options.im;
      const options: ServerOptions = localHost && projectFor ? {
        ...current.options,
        im: {
          ...im,
          handleImRequest: input => discussionSurfaces(localHost, projectFor, current.collab.identity, current.collab.continuity, im, authenticated, input),
        },
      } : current.options;
      await createServerRequestHandler(options, () => origin)(request, response);
      return true;
    },
    /** One message of a project's discussion as this device has it: of the cloud room the project is linked to, else of the room kept here. */
    message(projectId: string, messageId: string): DiscussionMessageAt | undefined {
      if (stopping) return undefined;
      const link = cloud?.cache(cache => cache.link(projectId));
      if (cloud && link) {
        const found = link.revoked ? null : cloud.cache(cache => cache.message(link.room, messageId));
        return found ? { message_id: found.id, thread_id: found.threadId, author: found.authorDisplayName, body: found.body } : undefined;
      }
      return teamSpace ? undefined : (resources ??= initialize()).collab.im.messageIn(projectId, messageId);
    },
    /** What was looked for in a project's discussion as this device has it, the same way; undefined where it has none. What is typed is not sent to the room's server. */
    find(projectId: string, query: string | undefined, lines: number): DiscussionFound | undefined {
      if (stopping) return undefined;
      const link = cloud?.cache(cache => cache.link(projectId));
      if (cloud && link) return link.revoked ? undefined : cloud.cache(cache => cache.find(link.room, cloud.member.id, query, lines));
      return teamSpace ? undefined : (resources ??= initialize()).collab.im.find(projectId, query, lines);
    },
    /** What was said around one message, or lately, in one topic. Of a cloud room what was said between is asked for first: one found alone is here without its neighbours. */
    async near(projectId: string, threadId: string | null, messageId: string | undefined, count: number, signal?: AbortSignal): Promise<DiscussionStretch | undefined> {
      if (stopping) return undefined;
      const link = cloud?.cache(cache => cache.link(projectId));
      if (!cloud || !link) return teamSpace ? undefined : (resources ??= initialize()).collab.im.near(projectId, threadId, messageId, count);
      if (link.revoked) return undefined;
      const at = messageId === undefined ? undefined : cloud.cache(cache => cache.message(link.room, messageId))?.sequence;
      // What came before it and after it, and only for as long as a person waits: without a connection it is read as far as it is here.
      if (at !== undefined) await untilAborted(Promise.all([cloud.history(link, threadId ?? "", at + 1), cloud.since(link, at)]), AbortSignal.any([AbortSignal.timeout(HISTORY_WAIT_MS), ...(signal ? [signal] : [])]))
        .catch(error => { signal?.throwIfAborted(); hostLog.warn("host", "discussion_history_unread", error); });
      const now = cloud.cache(cache => cache.link(projectId));
      return !now || now.revoked || now.room !== link.room ? undefined : cloud.cache(cache => cache.near(link.room, cloud.member.id, threadId ?? "", messageId, count));
    },
    /** End SSE before http.Server.close waits for its active connections. */
    stop(): void {
      stopping = true;
      cloud?.close();
      resources?.collab.events.close();
    },
    /** The host calls this after HTTP requests finish; no request can use a closed DB. */
    close(): void {
      cloud?.close();
      stopping = true;
      const current = resources;
      resources = null;
      if (current) { current.unlisten(); current.collab.close(); }
    },
  };
}
