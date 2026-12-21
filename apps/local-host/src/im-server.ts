import type { CloudImClient } from "./cloud-im-client.js";
import { cloudImHttp } from "./cloud-im-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { ImError, openServerDatabase, Identity, ServerEvents, ContinuityService, createServerRequestHandler, createImDomain, type ServerOptions } from "@molis-ai/molis-work-module-local-collab";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { DISCUSSION_HOME_STORE } from "./home-table-schemas.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import { discussionSurfaces, type DiscussionProjectLookup } from "./im-discussion-surfaces.js";
import { platformChanged } from "./platform-changes.js";
import { ActionError, defineErrorCodes } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText } from "@molis-ai/molis-work-host-base";
import { sendLocalWebRefusal } from "./web-http.js";

const imErrors = defineErrorCodes("im", { stopping: "unavailable" });
const serverErrors = defineErrorCodes("im.server", { host_denied: "forbidden", catalog_unavailable: "internal" });

/** Only the IM surface is mounted here; the shared server owns identity and transport. */
export function createLocalImServer(homeDirectory: string, projectFor?: DiscussionProjectLookup, localHost?: MolisWorkLocalHost, cloud?: CloudImClient, teamSpace=false) {
  let resources: ReturnType<typeof initialize> | null = null;
  let stopping = false;

  function initialize() {
    // The standalone launcher takes an explicit --state; use this directory to share state.
    const storage = openServerDatabase(join(homeDirectory, DISCUSSION_HOME_STORE.path));
    try {
      const identity = new Identity(storage.db), events = new ServerEvents(storage.db);
      const unlisten = events.onNotify(() => platformChanged(homeDirectory, "discussion"));
      const continuity = new ContinuityService(storage.db, identity, events, () => {
        throw new Error("The local IM mount does not expose project continuity actions");
      });
      return { storage, events, unlisten, identity, continuity, options: { identity, events, continuity,
        im: createImDomain({ db: storage.db, identity, events }),
      } };
    } catch (error) { storage.close(); throw error; }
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
          if (request.method !== 'POST' || !projectFor) throw new ActionError("actions.forbidden", "Discussion connection is not allowed on this route", { text_key: "common.error.forbidden" });
          let project: { id: string; title: string } | null;
          // A catalog that cannot be read is the service's failure (written where it was read), not a project the caller may not join.
          try { project = await projectFor(decodeURIComponent(connect[1]!)); }
          catch {
            sendLocalWebRefusal(response, serverErrors.catalog_unavailable("Discussion project catalog unavailable", { key: "common.error.internal" }));
            return true;
          }
          if (!project) throw new ActionError("actions.forbidden", "Discussion project not found", { text_key: "common.error.not-found" });
          let session = current.identity.session(request);
          const stored = current.continuity.projectOwner(project.id);
          // Possession of the host control token authorizes this local operator.
          // The persisted project owner is the authority; no browser-supplied ID/name is accepted.
          if (!session?.member_id && stored) {
            const {code} = current.identity.code('bootstrap', stored.id);
            session = current.identity.connect({code, display_name: stored.display_name, device_label: readWorkbenchText("workbench.discussion.local-device-label")}, request, response, false);
          }
          if (session?.member_id) {
            const member = current.identity.requireMember(session);
            if (!stored) current.continuity.registerProject({ id: project.id, title: project.title, item_ids: [], artifacts: [] }, member.id);
            current.identity.access(session,project.id);
            if (stored) current.continuity.syncProjectTitle(project);
          }
          // A new project without an owner still needs the normal name form.
          response.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
          response.end(JSON.stringify({ok:true}));
        } catch (error) {
          sendLocalWebRefusal(response, error instanceof ImError
            ? new ActionError(error.code, "Discussion connection refused", { kind: "forbidden", text_key: "common.error.forbidden", cause: error })
            : error);
        }
        return true;
      }
      // A per-request closure supports local aliases without sharing mutable Origin state.
      const im = current.options.im;
      const options: ServerOptions = localHost && projectFor ? { ...current.options, im: { ...im,
        handleImRequest: input => discussionSurfaces(localHost, projectFor, current.identity, current.continuity, im, authenticated, input),
      } } : current.options;
      await createServerRequestHandler(options, () => origin)(request, response);
      return true;
    },
    /** End SSE before http.Server.close waits for its active connections. */
    stop(): void {
      stopping = true;
      cloud?.close();
      resources?.events.close();
    },
    /** The host calls this after HTTP requests finish; no request can use a closed DB. */
    close(): void {
      cloud?.close();
      stopping = true;
      const current = resources;
      resources = null;
      if (current) { current.unlisten(); current.events.close(); current.storage.close(); }
    },
  };
}

export { DISCUSSION_HOME_STORE } from "./home-table-schemas.js";
