import type { HostActionClients, HostHomeParts } from "./project-host-ports.js";
import { homeIntegrationRegistry } from "./integration-registry.js";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readNativePluginJsonBody } from "./native-plugin-http.js";
import { sendLocalWebJson as json, sendLocalWebRefusal, writeLocalJson } from "./web-http.js";
import { listConnectorConnectionViews } from "./connectors/access.js";
import { connectorLoginReady } from "./connectors/directory.js";
import { presentContextJourney, withContextJourneys } from "./context-onboarding-store.js";
import { contextFailure } from "./context-onboarding-errors.js";
import { verifySessionReview } from "./context-onboarding-read.js";
import { sessionReadRefusal } from "./context-onboarding-sessions.js";
import { codeRoot } from "./context-onboarding-sources.js";
import { draftPartition } from "./context-onboarding-adopt.js";
import { contextReferenceText, readContextJourney, type ContextOnboardingPorts } from "./context-onboarding-service.js";
import { sameInstalledRelease } from "./installed-stage-identity.js";
import type { OnboardingMaterialKind } from "./onboarding-takers.js";
import { existingPartitionPluginHost } from "./partition-plugin-hosts.js";
import { pluginPagesFor } from "./plugin-page-authority.js";
import { ActionError, LOCAL_PERSON_ACTOR_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ContextJourney } from "./context-onboarding-store.js";
import { onboardingTextModel } from "./configured-text-port.js";
import { contextOnboardingActions as actions, contextOnboardingDoor as door, type ContextOnboardingEntry } from "./context-onboarding-actions.js";
import { responseAbortSignal } from "./web-entry-actions.js";

/** Reads stay HTTP; each write is the person's call of its `onboarding.context.*` action through the page's door (B9). */
export function createContextOnboardingHttp(ports: ContextOnboardingPorts, host: HostActionClients & HostHomeParts, accountCurrent?: () => void) {
  return async (req: IncomingMessage, res: ServerResponse, url: URL, home: string): Promise<boolean> => {
    let signal: AbortSignal | undefined;
    // Only a write needs the request's signal; reads and non-onboarding routes do not attach a close listener.
    const as = (entry: Partial<ContextOnboardingEntry> = {}) => ({
      host,
      request: req,
      entry: { home, ports, ...entry },
      signal: signal ??= responseAbortSignal(res),
      ...(accountCurrent ? { assertCurrent: accountCurrent } : {}),
    });
    const prefix = "/api/onboarding/context";
    if (url.pathname !== prefix && !url.pathname.startsWith(prefix + "/")) return false;
    const publish = async (journey: ContextJourney) => {
      if (!journey.session_keys || !journey.session_revision || journey.phase === "complete") return journey;
      try {
        await verifySessionReview(home, journey, ports, undefined, accountCurrent);
        const latest = withContextJourneys(home, store => store.get(journey.id));
        if (latest.epoch === journey.epoch) return journey;
        throw new ActionError("actions.conflict", "Session review superseded", { text_key: "workbench.sessions.organize-changed" });
      } catch (error) {
        // Revoked drafts and staged originals must not leak through readback or an idempotent command replay.
        return presentContextJourney({ id: journey.id, project_id: journey.project_id, existing: true, session_keys: journey.session_keys,
          updated_at: journey.updated_at, model: null, error: null, summary: null, sources: [], phase: "failed",
          failure: sessionReadRefusal(error, true) ?? contextFailure(error) });
      }
    };
    try {
      if (req.method === "GET" && url.pathname === prefix) {
        const model = await onboardingTextModel(home, ports.model);
        if (url.searchParams.get("sessions") === "1") {
          const projectId = url.searchParams.get("project");
          if (!projectId) throw new ActionError("actions.input_invalid", "Session review requires a project", { text_key: "workbench.sessions.error.project-required" });
          await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(projectId));
          json(res, 200, { ...withContextJourneys(home, store => store.sessionJourneys(projectId)),
            document_takers: named(ports, "documents"), ai_available: Boolean(model.completeText) });
          return true;
        }
        const mailboxes = await Promise.all((await homeIntegrationRegistry(home)).mailboxes().map(async driver => ({
          service_id: driver.service_id,
          title: driver.title,
          account_title: driver.account_title,
          configured: await connectorLoginReady(home, driver.service_id),
          connections: listConnectorConnectionViews(home, driver.service_id).filter(row => row.auth_method === "oauth" || row.auth_method === "token"),
        })));
        json(res, 200, {
          mailboxes,
          model: model.runtimeLabel ?? null,
          ai_available: Boolean(model.completeText),
          resume: withContextJourneys(home, store => store.latestIncomplete(url.searchParams.get("project"))),
          // The plugins that draft and that keep documents, by name, only when there are several to choose from (contract-design §2.5).
          draft_takers: choice(ports, "drafts"),
          document_takers: choice(ports, "documents"),
        });
        return true;
      }
      if (req.method === "POST" && url.pathname === prefix) {
        const input = await readNativePluginJsonBody(req);
        json(res, 201, await publish(await door.invoke(as(), actions.create.definition, { id: String(input.id ?? ""), ...(typeof input.project_id === "string" ? { project_id: input.project_id } : {}) }))); return true;
      }
      const match = url.pathname.match(/^\/api\/onboarding\/context\/([a-z0-9-]+)(?:\/(selection|start|adopt|draft|reopen|files|secret|words)|\/text\/([0-9a-f]{64}))?$/u);
      if (!match) { sendLocalWebRefusal(res, new ActionError("actions.missing", "Unknown onboarding endpoint", { text_key: "common.error.endpoint-not-found" })); return true; }
      const id = match[1]!;
      // One chosen file per request, as the raw body (no size limit, user 2026-10-22); the selection names it by the digest returned.
      if (req.method === "POST" && match[2] === "files") json(res, 201, await door.invoke(as({ body: req }), actions.stageFile.definition, { journey: id, path: url.searchParams.get("path") }));
      else if (req.method === "GET" && match[3]) { const text = await contextReferenceText(home, id, match[3]); let shown = 0, end = 0, chars = 0;
        for (const point of text) {
          if (++chars <= 200_000) { end += point.length; shown++; }
        }
        json(res, 200, { text: text.slice(0, end), chars, shown }); }
      else if (req.method === "GET" && !match[2]) {
        // The plugins that declare they take a code folder, by name, only while this round has one to hand over (batch12-design §7.3).
        const journey = readScopedJourney(home, id, url.searchParams.get("project"));
        // A round for an existing project shows that project's name; the page cannot read the catalog itself.
        const project = journey.existing ? await ports.withCatalog({ homeDirectory: home }, catalog => catalog.getProject(journey.project_id).display_name).catch(() => null) : null;
        json(res, 200, { ...await publish(journey), ...(journey.existing ? { project_title: project } : {}), takers: codeRoot(journey) ? named(ports, "code_root") : [] });
      }
      // The drafting plugin's words for the drafts this round shows (surface-composition §14.6): asked once the drafts are there, not on each poll.
      else if (req.method === "GET" && match[2] === "words") json(res, 200, { surface_text: draftWords(home, readScopedJourney(home, id, url.searchParams.get("project")), host) });
      else if (req.method === "POST" && match[2] === "reopen") json(res, 200, await door.invoke(as(), actions.reopen.definition, { journey: id }));
      else if (req.method === "POST" && match[2] === "selection") json(res, 200, await door.invoke(as(), actions.select.definition, { journey: id, body: await readNativePluginJsonBody(req, 72_000_000) }));
      else if (req.method === "POST" && match[2] === "start") json(res, 202, await publish(await door.invoke(as(), actions.start.definition, { journey: id })));
      else if (req.method === "POST" && match[2] === "draft") json(res, 200, await publish(await door.invoke(as(), actions.draft.definition, { journey: id, body: await readNativePluginJsonBody(req) })));
      else if (req.method === "POST" && match[2] === "adopt") json(res, 200, await publish(await door.invoke(as(), actions.adopt.definition, { journey: id, body: await readNativePluginJsonBody(req) })));
      else if (req.method === "POST" && match[2] === "secret") json(res, 200, await door.invoke(as(), actions.secret.definition, { journey: id, body: await readNativePluginJsonBody(req) }));
      else writeLocalJson(res, 405, { error: "Method not allowed" });
    } catch (error) {
      sendLocalWebRefusal(res, error);
    }
    return true;
  };
}

function readScopedJourney(home: string, id: string, expectedProject: string | null): ContextJourney {
  if (expectedProject !== null) {
    const current = withContextJourneys(home, store => store.get(id));
    if ((current.existing ? current.project_id : null) !== expectedProject) {
      throw new ActionError("actions.input_invalid", "Invalid onboarding request", { text_key: "workbench.context-onboarding.request-failed-try-again" });
    }
  }
  return readContextJourney(home, id, expectedProject ?? undefined);
}

const named = (ports: ContextOnboardingPorts, kind: OnboardingMaterialKind) => (ports.takers?.(kind) ?? []).map(({ plugin_id, name }) => ({ plugin_id, name }));
const choice = (ports: ContextOnboardingPorts, kind: OnboardingMaterialKind) => { const takers = named(ports, kind); return takers.length > 1 ? takers : []; };

/** One grant for the keys the drafts name, from the exact running installation of the plugin that drafted them; none when it is not running or changed. */
function draftWords(home: string, journey: ContextJourney, host: HostActionClients & HostHomeParts): { ref: string; owner: string; positions: string[]; partition_id?: string | null }[] {
  const owner = journey.drafts?.plugin_id, keys = new Set<string>();
  for (const batch of journey.drafts?.batches ?? []) {
    for (const ref of batch.snapshot?.notes ?? []) if ("key" in ref && typeof ref.key === "string") keys.add(ref.key);
    for (const candidate of batch.snapshot?.candidates ?? []) {
      for (const ref of [candidate.label.text, ...candidate.meta]) if ("key" in ref && typeof ref.key === "string") keys.add(ref.key);
    }
  }
  if (!owner || !keys.size) return [];
  const partitionId = draftPartition(journey);
  const partitionPlatform = existingPartitionPluginHost(home)?.platform(owner, partitionId);
  const record = partitionPlatform
    ? partitionPlatform.installRecords.list().find(item => item.plugin_id === owner && item.state !== "uninstalled")
    : host.shelf?.installation(owner);
  const sourceProjectId = partitionPlatform ? partitionId : null;
  if (!record || record.plugin_id !== owner || record.state !== "running") return [];
  const drafted = journey.drafts;
  if (drafted?.install_id && drafted.installation_generation && drafted.manifest_digest
    && !sameInstalledRelease({ install_id: drafted.install_id, installation_generation: drafted.installation_generation, manifest_digest: drafted.manifest_digest }, record)) {
    return [];
  }
  const ref = pluginPagesFor(home).grantText(null, { plugin_id: owner, project_id: sourceProjectId, actor_id: LOCAL_PERSON_ACTOR_ID, install_id: record.install_id,
    installation_generation: record.installation_generation }, keys, () => {
    const now = partitionPlatform
      ? existingPartitionPluginHost(home)?.platform(owner, partitionId)?.installRecords.get(record.install_id)
      : host.shelf?.installation(record.install_id);
    if (now?.state !== "running" || now.plugin_id !== owner || !sameInstalledRelease(record, now)) throw new ActionError("actions.forbidden", "the source of the draft words changed", { text_key: "common.error.forbidden" });
  });
  return ref ? [{ ref, owner, positions: ["onboarding:drafts"], ...(sourceProjectId !== null ? { partition_id: sourceProjectId } : {}) }] : [];
}
