import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import type { WorkbenchAppearance, WorkbenchAppearancePorts } from "@molis-ai/molis-work-ui-host";
import { ActionError, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { appearanceSelectionActions as actions, type TextRef, type UiAppearanceApplied, type UiDefinitionRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { BASELINE_FONT, BASELINE_SKIN } from "@molis-ai/molis-work-design-system";
import { say } from "@molis-ai/molis-work-plugin-sdk/ui";
import { installedAppearanceChoices, type AppearanceOwner } from "@molis-ai/molis-work-service-appearance";
import { bindLocalWebAction } from "./local-web-actions.js";
import { pluginPageRequest } from "./plugin-page-authority.js";
import { APPEARANCE_STYLESHEET_HREF } from "./web-assets.js";
import { readLocalWebBody, refuseLocalWebRequest, requestHost, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { type WebLocale } from "./web-locale.js";
import { appearanceLocale, webPageToken, webRequestAuthenticated } from "@molis-ai/molis-work-host-base";
import { platformChanged } from "./platform-changes.js";

const selectionPath = "/api/ui/appearance";
const same = (first: UiDefinitionRef, second: UiDefinitionRef): boolean => first.id === second.id && first.revision === second.revision;
function documentAppearance(snapshot: WorkbenchAppearance["snapshot"], selection: WorkbenchAppearance["selection"]): WorkbenchAppearance {
  const baseline = same(snapshot.skin, BASELINE_SKIN.ref) && same(snapshot.font.scheme, BASELINE_FONT.ref) && same(snapshot.font.mono, BASELINE_FONT.ref);
  return { snapshot, selection, stylesheet: baseline ? null : APPEARANCE_STYLESHEET_HREF };
}

const label = (ref: TextRef) => say.text("literal" in ref ? ref : { ...ref, owner: "workbench" });

export function createWorkbenchAppearancePorts(owner: AppearanceOwner<WebLocale>): WorkbenchAppearancePorts {
  return {
    current() {
      const { snapshot, selection } = owner.current(appearanceLocale());
      return documentAppearance(snapshot, selection);
    },
    choices() {
      const { skins, fonts } = installedAppearanceChoices();
      return { stylesheet: APPEARANCE_STYLESHEET_HREF, baseline: { skin: BASELINE_SKIN.ref, font: BASELINE_FONT.ref },
        skins: skins.map(skin => ({ ...skin, name: label(skin.name), name_ref: skin.name })),
        fonts: fonts.map(font => ({ ...font, name: label(font.name), name_ref: font.name })) };
    },
  };
}

/**
 * The Home's appearance over HTTP: read it, or put a choice to use. A change, from here or anywhere else, is said once on the Home's
 * page bus (`platform` frame, topic `appearance`); every top-level page rereads it from `GET /api/ui/appearance`.
 */
export function createAppearanceHttp(owner: AppearanceOwner<WebLocale>, host: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, controlToken: string, home: string, assertAccountCurrent?: () => void) {
  const ports = createWorkbenchAppearancePorts(owner);
  const unsubscribe = owner.subscribe(() => platformChanged(home, "appearance"));

  async function handle(request: IncomingMessage, response: ServerResponse, url: URL): Promise<boolean> {
    if (url.pathname !== selectionPath) return false;
    // A read or a write carries the proof from the document that sent it. A current cookie by itself cannot speak for an old document.
    if (pluginPageRequest(request) || !request.headers["x-molis-work-page-session"] || !webPageToken(request) || !webRequestAuthenticated(request, controlToken)
      || (request.headers.origin !== undefined && request.headers.origin !== `http://${requestHost(request)}`)
      || (request.headers["sec-fetch-site"] !== undefined && request.headers["sec-fetch-site"] !== "same-origin")) {
      refuseLocalWebRequest(response); return true;
    }
    assertAccountCurrent?.();
    const cancel = new AbortController();
    const entry = { signal: cancel.signal, assertCurrent: assertAccountCurrent };
    const disconnected = () => { if (!response.writableFinished) cancel.abort(new ActionError("actions.cancelled", "Appearance request disconnected", { text_key: "common.error.cancelled" })); };
    response.once("close", disconnected);
    try {
      if (request.method === "GET") {
        await bindLocalWebAction(host, undefined, actions.get, entry).invoke(actions.get, {});
        sendLocalWebJson(response, 200, { current: ports.current() });
      } else if (request.method === "POST") {
        // The body is checked by the action's own input schema.
        const apply: ActionDefinition<unknown, UiAppearanceApplied> = actions.apply;
        const { selection } = await bindLocalWebAction(host, undefined, apply, entry).invoke(apply, await readLocalWebBody(request, 8_192));
        const { snapshot } = owner.preview(selection, appearanceLocale());
        if (!response.destroyed) sendLocalWebJson(response, 200, { current: documentAppearance(snapshot, selection) });
      } else {
        writeLocalJson(response, 405, { error: "Method not allowed" });
      }
    } catch (error) {
      if (!response.destroyed) sendLocalWebRefusal(response, error);
    } finally {
      response.off("close", disconnected);
      if (response.destroyed && !response.writableEnded) {
        response.statusCode = 503;
        response.end();
      }
    }
    return true;
  }

  return { handle, close: unsubscribe };
}
