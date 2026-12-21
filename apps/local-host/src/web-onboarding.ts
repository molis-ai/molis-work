import type { HostActionClients, HostActionDirectory, HostAuthorizationAccess, HostHomeParts, HostProjects } from "./project-host-ports.js";
import { ActionError, PERSONAL_SPACE_PROJECT_ID, type ActionDefinition } from "@molis-ai/molis-work-contracts/platform/actions";
import { bindLocalWebAction, bindLocalWebActions, bindLocalWebProjectAiActions } from "./local-web-actions.js";
import { SESSIONS_HISTORY_PERMISSION, SESSIONS_READ_PERMISSION } from "@molis-ai/molis-work-contracts/services/sessions";
import { placementActions, type PlacedObject } from "@molis-ai/molis-work-contracts/services/placement";
import { onboardingTakers, type OnboardingMaterialKind } from "./onboarding-takers.js";
import { createContextOnboardingHttp } from "./web-context-onboarding.js";
import { resolveConfiguredHome } from "./product-home.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
import { assertOnboardingWritable, molisWorkOnboardingStatus, dismissMolisWorkOnboarding, completeMolisWorkOnboarding } from "./onboarding.js";
import { projectNavigation } from "./web-project-presentation.js";
import { requestAbortSignal, sendLocalWebJson as sendJson, sendLocalWebRefusal, readLocalWebBody as readBody } from "./web-http.js";
import { captureWebSessionAuthority } from "@molis-ai/molis-work-host-base";
import type { LocalWebCatalogRunner } from "./web-project-settings.js";
import type { createLocalHostWorkbenchRenderer } from "./workbench-renderer.js";

interface OnboardingHttpPorts {
  cliAvailability(): Promise<Record<string, boolean>>;
  withCatalog: LocalWebCatalogRunner;
  renderOnboarding: ReturnType<typeof createLocalHostWorkbenchRenderer>["renderMolisWorkOnboarding"];
  pageCsp: string;
}

/**
 * The blank start below reads the personal space already created at Home initialization and writes down that onboarding is done. A record
 * this build may not replace is answered with its refusal first (upgrade-chain-design §2.6), by the same check as the context journey's.
 */
function refusedBeforeMaking(response: ServerResponse, homeDirectory: string | undefined): boolean {
  try { assertOnboardingWritable(homeDirectory); return false; }
  catch (error) { sendLocalWebRefusal(response, error); return true; }
}

/** Who takes a code folder is what Manifests declare; each is called with its own declared action's permissions only (batch12-design §7.7 C1). */
function takePorts(ports: OnboardingHttpPorts, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, home: string) {
  return {
    takers: <K extends OnboardingMaterialKind>(kind: K) => onboardingTakers(kind, { home }),
    take: async (home: string, projectId: string, definition: ActionDefinition, signal?: AbortSignal) => {
      const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
      return bindLocalWebAction(localHost, molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }), definition, signal ? { signal } : {});
    },
    move: async (_home: string, object: PlacedObject, to: string) => {
      await bindLocalWebAction(localHost, undefined, placementActions.move).invoke(placementActions.move, { object, to_project_id: to });
    },
  };
}

export function createLocalOnboardingHttp(ports: OnboardingHttpPorts) {
  return async function handleOnboarding(request: IncomingMessage, response: ServerResponse, url: URL, homeDirectory: string | undefined, projectCount: number, localHost: HostActionClients & HostActionDirectory & HostAuthorizationAccess & HostHomeParts & HostProjects, controlToken: string, accountCurrent?: () => void): Promise<boolean> {
    if (await createContextOnboardingHttp({ ...ports, actions: async (home, projectId, original_file) => {
      const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
      const reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      // The 成果库's imports, by what the person holds (PG-008); a taker's own action is bound by itself (`take`), with its own permissions.
      return bindLocalWebActions(localHost, reference, ["artifacts:read", "artifacts:write"], { ...(original_file ? { original_file } : {}), ...(accountCurrent ? { assertCurrent: accountCurrent } : {}) });
    }, sessions: async (home, projectId, signal) => {
      const project = await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
      return bindLocalWebProjectAiActions(localHost, molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id }), [SESSIONS_READ_PERMISSION, SESSIONS_HISTORY_PERMISSION], { signal, ...(accountCurrent ? { assertCurrent: accountCurrent } : {}) });
    }, consent: (_home, projectId, enabled) => localHost.recordPersonEnabledConsent(projectId, enabled), ...takePorts(ports, localHost, homeDirectory ?? resolveConfiguredHome()) }, localHost, accountCurrent)(request, response, url, homeDirectory ?? resolveConfiguredHome())) return true;
    if (request.method === "GET" && url.pathname === "/api/onboarding/status") {
      sendJson(response, 200, molisWorkOnboardingStatus(homeDirectory, projectCount));
      return true;
    }
    // “空白开始”不必先建项目：进入个人空间，之后随时建项目、把内容移过去。
    if (request.method === "POST" && url.pathname === "/api/onboarding/personal") {
      const sessionCurrent = captureWebSessionAuthority();
      const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Onboarding cancelled", { text_key: "common.error.cancelled" }));
      const assertCurrent = () => {
        disconnected.signal.throwIfAborted();
        sessionCurrent();
        accountCurrent?.();
        if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host closing", { text_key: "common.error.unavailable" });
      };
      try {
        assertCurrent();
        if (refusedBeforeMaking(response, homeDirectory)) return true;
        // Every Home has the personal space from the catalog's first open (batch 106): this reads it, never makes it.
        const space = await ports.withCatalog({ homeDirectory }, catalog => catalog.getProject(PERSONAL_SPACE_PROJECT_ID));
        assertCurrent();
        completeMolisWorkOnboarding(homeDirectory, space.project_id);
        sendJson(response, 200, { project: projectNavigation(space), path: `/projects/${encodeURIComponent(space.project_id)}/` });
      } catch (error) {
        if (error instanceof ActionError) { sendLocalWebRefusal(response, error); return true; }
        throw error;
      } finally {
        disconnected.dispose();
      }
      return true;
    }
    if (request.method === "POST" && url.pathname === "/api/onboarding/dismiss") {
      const sessionCurrent = captureWebSessionAuthority();
      const disconnected = requestAbortSignal(request, response, new ActionError("actions.cancelled", "Onboarding cancelled", { text_key: "common.error.cancelled" }));
      const assertCurrent = () => {
        disconnected.signal.throwIfAborted();
        sessionCurrent();
        accountCurrent?.();
        if (localHost.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host closing", { text_key: "common.error.unavailable" });
      };
      try {
        assertCurrent();
        const body = await readBody(request);
        assertCurrent();
        const kind = body.kind === "first_run" || body.kind === "update" ? body.kind : null;
        if (!kind) {
          sendLocalWebRefusal(response, new ActionError("actions.input_invalid", "Invalid onboarding section", { text_key: "workbench.onboarding.confirm-which-onboarding-section-want-dismiss" }));
          return true;
        }
        sendJson(response, 200, {
          state: dismissMolisWorkOnboarding(homeDirectory, kind),
        });
      } catch (error) {
        if (error instanceof ActionError) { sendLocalWebRefusal(response, error); return true; }
        throw error;
      } finally {
        disconnected.dispose();
      }
      return true;
    }
    if (request.method === "GET" && url.pathname === "/onboarding") {
      const status = molisWorkOnboardingStatus(homeDirectory, projectCount);
      const requestedMode = url.searchParams.get("mode");
      // The first run is for a person who has not met the product yet: one who put it off or finished it and has no project
      // right now begins a new project the way anyone does, without the opening and Welcome again. So does one who asks for a
      // new project outright while the first run still stands (the first card's other button).
      const mode = requestedMode === "update" || (status.update_required && requestedMode !== "new-project")
        ? "update"
        : status.first_run_required && requestedMode !== "new-project"
          ? "first_run"
          : "new_project";
      response.writeHead(200, {
        "content-type": "text/html; charset=utf-8",
        "cache-control": "no-store",
        "content-security-policy": ports.pageCsp,
        "x-content-type-options": "nosniff",
        "referrer-policy": "same-origin",
      });
      response.end(ports.renderOnboarding({
        mode,
        noProject: projectCount === 0,
        currentVersion: status.current_version,
        controlToken,
        cliAvailability: await ports.cliAvailability(),
      }));
      return true;
    }
    return false;
  };
}
