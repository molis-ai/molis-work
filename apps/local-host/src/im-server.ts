import type { CloudImClient } from "./cloud-im-client.js";
import { cloudImHttp } from "./cloud-im-http.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { currentLocale, DEFAULT_WEB_LOCALE, webLanguage } from "./web-locale.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { join } from "node:path";
import { openServerDatabase, SERVER_DATABASE_BASELINE, Identity, ServerEvents, ContinuityService, createServerRequestHandler, createImDomain, type ServerOptions } from "@molis-ai/molis-work-module-local-collab";
import { renderImPage, IM_STYLES, IM_CLIENT_SCRIPT } from "@molis-ai/molis-work-im-ui";
import { frameUiLanguage } from "@molis-ai/molis-work-plugin-sdk/ui";
import { isLoopbackHostname } from "@molis-ai/molis-work-contracts/platform/loopback";
import { homeToolKeysScript } from "@molis-ai/molis-work-app-workbench";
import type { HomeStoreDeclaration } from "@molis-ai/molis-work-storage";
import type { MolisWorkLocalHost } from "./project-host.js";
import { discussionSurfaces, type DiscussionProjectLookup } from "./im-discussion-surfaces.js";
import { localizeWebErrorMessage, readErrorWord } from "./ui-error-words.js";

/** Only the IM surface is mounted here; the shared server owns identity and transport. */
export function createLocalImServer(homeDirectory: string, projectFor?: DiscussionProjectLookup, localHost?: MolisWorkLocalHost, cloud?: CloudImClient, teamSpace=false) {
  let resources: ReturnType<typeof initialize> | null = null;
  let stopping = false;

  function initialize() {
    // The standalone launcher takes an explicit --state; use this directory to share state.
    const storage = openServerDatabase(join(homeDirectory, DISCUSSION_HOME_STORE.path));
    try {
      const identity = new Identity(storage.db), events = new ServerEvents(storage.db);
      const continuity = new ContinuityService(storage.db, identity, events, () => {
        throw new Error("The local IM mount does not expose project continuity actions");
      });
      return { storage, events, identity, continuity, options: { identity, events, continuity,
        im: createImDomain({ db: storage.db, identity, events }),
        // Here the discussion is a frame of the workbench: a Home tool's chord pressed in it goes up to the shell.
        imAssets: { html: () => renderImPage({ embedded: true, language: frameUiLanguage(webLanguage(currentLocale()) ?? webLanguage(DEFAULT_WEB_LOCALE)!) }), css: IM_STYLES, script: `${IM_CLIENT_SCRIPT};\n${homeToolKeysScript()}` },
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
        response.writeHead(403, {"content-type":"application/json","cache-control":"no-store"});
        response.end(JSON.stringify({error:readErrorWord("common.error.forbidden")}));
        return true;
      }
      if (stopping) {
        response.writeHead(503, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        response.end(JSON.stringify({ code: "im.stopping", error: readErrorWord("common.error.service-stopping") }));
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
        response.writeHead(403, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
        response.end(JSON.stringify({ code: "im.server.host_denied", error: readErrorWord("common.error.forbidden") }));
        return true;
      }
      const current = resources ??= initialize();
      // The caller has already verified the local control token and Origin. This
      // operator bridge is unavailable on the shared/public Server transport.
      if (connect) {
        try {
          if (request.method !== 'POST' || !projectFor) throw new Error(readErrorWord("common.error.method-not-allowed"));
          let project: { id: string; title: string } | null;
          // A catalog that cannot be read is the service's failure (written where it was read), not a project the caller may not join.
          try { project = await projectFor(decodeURIComponent(connect[1]!)); }
          catch { response.writeHead(500, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' }); response.end(JSON.stringify({ code: 'im.server.catalog_unavailable', error: readErrorWord("common.error.unavailable") })); return true; }
          if (!project) throw new Error(readErrorWord("common.error.not-found"));
          let session = current.identity.session(request);
          const stored = current.continuity.projectOwner(project.id);
          // Possession of the host control token authorizes this local operator.
          // The persisted project owner is the authority; no browser-supplied ID/name is accepted.
          if (!session?.member_id && stored) {
            const {code} = current.identity.code('bootstrap', stored.id);
            session = current.identity.connect({code, display_name: stored.display_name, device_label: '本机工作台'}, request, response, false);
          }
          if (session?.member_id) {
            const member = current.identity.requireMember(session);
            if (!stored) current.continuity.registerProject({ id: project.id, title: project.title, item_ids: [], artifacts: [] }, member.id);
            current.identity.access(session,project.id);
          }
          // A new project without an owner still needs the normal name form.
          response.writeHead(200,{'content-type':'application/json','cache-control':'no-store'});
          response.end(JSON.stringify({ok:true}));
        } catch (error) {
          response.writeHead(403,{'content-type':'application/json; charset=utf-8','cache-control':'no-store'});
          response.end(JSON.stringify({error:localizeWebErrorMessage(error, "common.error.forbidden")}));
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
      if (current) { current.events.close(); current.storage.close(); }
    },
  };
}

/** The discussion store (right panel 「讨论」) in the Home's store registry (W4-11): `server/server.sqlite`. */
export const DISCUSSION_HOME_STORE: HomeStoreDeclaration = { path: "server", library: { baseline: SERVER_DATABASE_BASELINE, file: "server.sqlite" } };
