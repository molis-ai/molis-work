import type { HostPersonEntry } from "./project-host-ports.js";
import type { MolisWorkLocalHost } from "./project-host.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { ActionError, type ActionCallContext, type ActionProviderRegistration } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { overviewReadAction, OVERVIEW_PROVIDER_ID } from "@molis-ai/molis-work-contracts/platform/plugin";
import { authorizationSettingsControl } from "./authorization-settings-control.js";
import { hostHasTextModel } from "@molis-ai/molis-work-service-models";
import { currentHostPresence } from "./host-endpoint.js";
import { homeScheduledRuns, hostOverviewSource, overviewPerson } from "./home-overview.js";
import { LOCAL_OWNER_PERMISSIONS, localWebActionContext } from "./local-web-actions.js";
import { expiredSeen, markExpiredSeen } from "./navigation-pins-store.js";
import { decideRuntimeRun, hasNetwork, runtimeExpiredSeenRequest, runtimeOverview, runtimeRunDecisionRequest, type RunsClient, type RuntimeOverviewPorts } from "./runtime-overview.js";
import { localizeActionErrorResponse } from "@molis-ai/molis-work-host-base";
import { responseAbortSignal, webEntryDoor, webEntryProvider } from "./web-entry-actions.js";
import { readLocalWebBody, sendLocalWebJson, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";

/**
 * The person's own client in the Home or in one open project, one context per request (N42): its discovery and every answer it
 * invokes share it, and each call still re-checks the person's authority, so a grant taken back meanwhile refuses.
 */
function personRuns(host: HostPersonEntry, reference: LocalHostProjectReference | undefined, assertCurrent?: () => void): RunsClient {
  const client = reference ? host.actionClient(reference) : host.homeActionClient();
  let pending: Promise<ActionCallContext> | undefined;
  const context = () => pending ??= localWebActionContext(host, reference, LOCAL_OWNER_PERMISSIONS, undefined, { assertCurrent });
  return { discover: async () => client.discover(await context()), invoke: async (action, input) => client.invoke(await context(), action, input) };
}

export function runtimeOverviewPorts(host: MolisWorkLocalHost, homeDirectory: string, assertCurrent?: () => void): RuntimeOverviewPorts {
  return {
    readableProjects: ids => host.overviewReadable(overviewPerson, ids),
    projectRuns: async window => {
      const source = hostOverviewSource(host);
      return source ? homeScheduledRuns(source, await host.partitions(), window) : null;
    },
    within: async (projectId, work) => {
      assertCurrent?.();
      if (projectId === null) return work(personRuns(host, undefined, assertCurrent));
      const allowed = await host.overviewReadable(overviewPerson, [projectId]);
      if (!allowed.includes(projectId)) return undefined;
      assertCurrent?.();
      // The panel lists a sleeping project's runs from the overview, so the person's 「现在做」 or 「跳过」 opens it to hand the run to its owner.
      const reference = host.projects().find(row => row.project_id === projectId && row.state !== "closing")
        ?? (await host.closedProjects()).find(row => row.project_id === projectId);
      assertCurrent?.();
      return reference ? host.withProject(reference, () => {
        assertCurrent?.();
        return work(personRuns(host, reference, assertCurrent));
      }) : undefined;
    },
    now: () => new Date(), online: hasNetwork,
    model: () => hostHasTextModel({ homeDirectory }),
    gaps: () => currentHostPresence()?.gaps() ?? [],
    expiredSeen: () => expiredSeen(homeDirectory),
  };
}

/**
 * The owners that answered each recent non-empty summary, keyed by home directory and `through`: 「知道了」 names only the summary,
 * and the Host moves the marks of the owners it heard from. Empty polls do not evict real summaries, and a missing cache entry
 * refuses with 409 so the client reloads instead of hiding the banner without persisting anything.
 */
const told = new Map<string, readonly string[]>();
const TOLD_KEPT = 256;

const toldKey = (homeDirectory: string, through: string) => `${homeDirectory}\u0000${through}`;

export const RUNTIME_OVERVIEW_PROVIDER_ID = "system.runtime-overview";

interface RuntimeOverviewEntry {
  readonly homeDirectory: string;
  readonly assertCurrent: () => void;
}

const runtimeOverviewDoor = webEntryDoor<RuntimeOverviewEntry>("runtime-overview");

export const runtimeOverviewActions = {
  expiredSeen: runtimeOverviewDoor.define({
    capability_id: "overview.expired.seen",
    title: "Acknowledge expired scheduled runs summary",
    description: "Record that the person has read the summary of scheduled runs skipped on their own.",
    scope: "home",
    effect: "local_write",
    input_schema: {
      type: "object",
      properties: {
        through: { type: "string", minLength: 1 },
      },
      required: ["through"],
    },
  }, async (entry, { through }, caller) => {
    const check = () => {
      caller.signal?.throwIfAborted();
      caller.assert_authority_current?.();
      entry.assertCurrent();
    };
    check();
    const owners = told.get(toldKey(entry.homeDirectory, through));
    if (!owners || owners.length === 0) {
      throw new ActionError("runtime.expired_summary_stale", "Expired run summary no longer current", {
        kind: "conflict",
        text_key: "workbench.runtime-overview.error.summary-stale",
      });
    }
    const now = new Date();
    await caller.beforeEffect();
    check();
    markExpiredSeen(entry.homeDirectory, through, owners, now);
    return {
      applied: true as const,
      seen_through: new Date(Math.min(Date.parse(through), now.getTime())).toISOString(),
    };
  }),
};

export function runtimeOverviewWebProvider(): ActionProviderRegistration {
  return webEntryProvider(
    RUNTIME_OVERVIEW_PROVIDER_ID,
    "运行概览",
    Object.values(runtimeOverviewActions),
    { owner: "workbench", key: "workbench.provider.runtime-overview" },
  );
}

/**
 * `GET /api/runtime/overview`: what runs on its own here, for the menu-bar panel, the quit confirmation and the Home's missed notice.
 * `POST /api/runtime/runs/decide`: 「现在做」 or 「跳过」 on one missed run, handed to its owner.
 * `POST /api/runtime/expired/seen`: the person read the summary of runs skipped on their own; it is not said again (`runs-expired-seen.ts`).
 */
export async function handleRuntimeOverviewHttp(request: IncomingMessage, response: ServerResponse, url: URL, host: MolisWorkLocalHost, homeDirectory: string | undefined, accountCurrent?: () => void): Promise<boolean> {
  if (!homeDirectory) return false;
  if (request.method === "POST" && url.pathname === "/api/runtime/overview/read") {
    const control = authorizationSettingsControl(request, response, host, accountCurrent);
    try {
      control.assertCurrent();
      const input = await readLocalWebBody(request);
      control.assertCurrent();
      const rows = await personRuns(host, undefined, control.assertCurrent).invoke({ ...overviewReadAction, provider_id: OVERVIEW_PROVIDER_ID }, input);
      control.assertCurrent();
      sendLocalWebJson(response, 200, rows);
    } finally {
      control.dispose();
    }
    return true;
  }
  if (request.method === "GET" && url.pathname === "/api/runtime/overview") {
    const { expired: { owners, ...expired }, ...overview } = await runtimeOverview(runtimeOverviewPorts(host, homeDirectory));
    if (expired.count > 0 && owners.length > 0) {
      const key = toldKey(homeDirectory, expired.through);
      told.delete(key);
      told.set(key, owners);
      for (const entry of told.keys()) {
        if (told.size <= TOLD_KEPT) break;
        told.delete(entry);
      }
    }
    sendLocalWebJson(response, 200, { ...overview, expired });
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/runtime/runs/decide") {
    const control = authorizationSettingsControl(request, response, host, accountCurrent);
    try {
      control.assertCurrent();
      const decision = runtimeRunDecisionRequest(await readLocalWebBody(request));
      control.assertCurrent();
      const decided = await decideRuntimeRun(runtimeOverviewPorts(host, homeDirectory, control.assertCurrent), decision);
      control.assertCurrent();
      sendLocalWebJson(response, 200, decided);
    } catch (error) {
      sendLocalWebRefusal(response, error);
    } finally {
      control.dispose();
    }
    return true;
  }
  if (request.method === "POST" && url.pathname === "/api/runtime/expired/seen") {
    const control = authorizationSettingsControl(request, response, host, accountCurrent);
    try {
      control.assertCurrent();
      const { through } = runtimeExpiredSeenRequest(await readLocalWebBody(request));
      control.assertCurrent();
      const result = await runtimeOverviewDoor.invoke({
        host,
        request,
        entry: { homeDirectory, assertCurrent: control.assertCurrent },
        signal: responseAbortSignal(response),
        assertCurrent: control.assertCurrent,
      }, runtimeOverviewActions.expiredSeen.definition, { through });
      control.assertCurrent();
      sendLocalWebJson(response, 200, result);
    } catch (error) {
      if (error instanceof ActionError && error.code === "runtime.expired_summary_stale") {
        const refusal = localizeActionErrorResponse(error);
        writeLocalJson(response, refusal.status, { ...refusal.body, applied: false });
      } else {
        sendLocalWebRefusal(response, error);
      }
    } finally {
      control.dispose();
    }
    return true;
  }
  return false;
}
