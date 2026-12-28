import { createHash } from "node:crypto";
import { ActionError, bindActionClient, requireSynchronous, type ActionCallContext, type ActionClient, type ActionExecutionContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { workspaceReadActions } from "@molis-ai/molis-work-contracts/modules/workspace-artifacts";
import type { AssistantCardChoice, AssistantPreparedCard } from "@molis-ai/molis-work-contracts/services/assistant";
import {
  AUTOMATION_ADOPTION_PROVIDER_ID, AUTOMATION_OFFER_INTERVAL_MS, AUTOMATION_OFFER_LIMIT, AUTOMATION_PROVIDER_ID,
  automationAdoptionActions, automationRecommendationActions,
  type AutomationOfferResult, type AutomationReport, type AutomationReportSaveResult, type AutomationSuggestion,
} from "@molis-ai/molis-work-contracts/services/automation-recommender";
import { listArg, t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { HostCardInput } from "@molis-ai/molis-work-service-assistant";
import {
  changeOfferRecord, offersQuiet, readOfferRecord, setOffersQuiet,
  type AutomationRecommender, type AutomationScanPorts, type OfferedItem,
} from "./automation-recommender/index.js";
import { listConnectorSettingsCards } from "@molis-ai/molis-work-service-connectors";
import { HOST_PROVIDER_ID } from "./local-provider-permissions.js";
import { bindLocalWebAction } from "./local-web-actions.js";
import type { OnboardingTaker } from "./onboarding.js";
import type { HostPersonEntry } from "./project-host-ports.js";
import { webEntryDoor, webEntryProvider } from "./web-entry-actions.js";

// ---- Proactive automation offers ----

export interface AutomationOfferHooks {
  place(input: HostCardInput, assertCurrent: () => void): Promise<{ work_id: string }>;
  notify(work: { work_id: string; title: string }, count: number, dedupe: string): void;
}

export const AUTOMATION_OFFER_SURFACE = "automation-recommendations";
const ADOPTABLE = new Set(["skills", "connections"]);

type Subject = { actor: string; project: string; incarnation: string };

function connectionWhy(row: AutomationSuggestion): string {
  const found = row.evidence.flatMap(entry => (entry.hints ?? []).map(hint => `${entry.path} · ${hint.hint}`));
  return uiText.text("workbench.automation-adoption.connection-why", { where: found.length ? listArg(found.slice(0, 2)) : row.evidence[0]?.path || "" });
}

function choiceOf(row: AutomationSuggestion): AssistantCardChoice {
  const description = row.next.kind === "skill"
    ? uiText.text("workbench.automation-adoption.skill-detail", { source: row.requirements.slice(0, 2).join(" · "), why: row.reason })
    : connectionWhy(row);
  const review = row.next.kind === "skill" ? [description,
    ...(row.requirements.length > 2 ? [uiText.text("workbench.automation-adoption.declared-tools", { tools: listArg(row.requirements.slice(2)) })] : []),
    row.risk] : [description, row.effect, row.risk];
  return { value: row.id, label: row.title, description: review.filter(Boolean).join(" · ") };
}

function offered(row: AutomationSuggestion): OfferedItem | null {
  if (row.next.kind === "skill") return { id: row.id, title: row.title, kind: "skill", install_id: row.next.ref.install_id, skill_id: row.next.ref.skill_id };
  if (row.next.kind === "connection") return { id: row.id, title: row.title, kind: "connection", service_id: row.next.service_id };
  return null;
}

export async function offerProjectAutomation(home: string, subject: Subject, report: AutomationReport, hooks: AutomationOfferHooks, assertCurrent: () => void, now = new Date()): Promise<AutomationOfferResult> {
  if (report.gaps.some(gap => gap.code === "no-workspace")) {
    changeOfferRecord(home, subject, record => ({ result: undefined, next: { ...record, looked_at: now.toISOString() } }), assertCurrent);
    return { offered: false, reason: "no-workspace" };
  }
  const record = readOfferRecord(home, subject);
  const told = new Set(record.told);
  const adoptable = report.groups
    .filter(group => ADOPTABLE.has(group.category))
    .flatMap(group => group.suggestions)
    .filter(row => offered(row) !== null);
  let preparableConnections: ReadonlySet<string> | null = null;
  if (adoptable.some(row => row.next.kind === "connection")) {
    const cards = await listConnectorSettingsCards(home);
    assertCurrent();
    preparableConnections = new Set(
      cards
        .filter(entry => entry.method_options?.some(option => (option.kind === "oauth" && option.login_ready) || option.kind === "token"))
        .map(entry => entry.connector_id),
    );
  }
  const rows = adoptable.filter(row => row.next.kind !== "connection" || Boolean(preparableConnections?.has(row.next.service_id)));
  const fresh = rows.filter(row => !told.has(row.id));
  if (!fresh.length) {
    changeOfferRecord(home, subject, current => ({ result: undefined, next: { ...current, looked_at: now.toISOString() } }), assertCurrent);
    return { offered: false, reason: "nothing-new" };
  }
  const rank = (row: AutomationSuggestion) => (told.has(row.id) ? 2 : 0) + (row.confidence === "high" ? 0 : 1);
  const chosen: AutomationSuggestion[] = [];
  for (const row of [...rows].sort((a, b) => rank(a) - rank(b) || b.evidence.length - a.evidence.length)) {
    if (chosen.length >= AUTOMATION_OFFER_LIMIT) break;
    if (row.next.kind === "connection" && chosen.some(item => item.next.kind === "connection")) continue;
    chosen.push(row);
  }
  const choices = chosen.map(choiceOf);
  const card: AssistantPreparedCard = {
    title: uiText.text("workbench.automation-adoption.turn-on"),
    summary: uiText.text("workbench.automation-adoption.card-summary", { count: chosen.length }),
    reference: { capability_id: automationAdoptionActions.adopt.capability_id, provider_id: AUTOMATION_ADOPTION_PROVIDER_ID },
    input: { adopt: chosen.map(row => row.id), never: [], skill_state: "auto" },
    editable: ["adopt", "never", "skill_state"],
    choices: { adopt: choices, never: choices },
  };
  const title = uiText.text("workbench.automation-adoption.work-title");
  const placed = await hooks.place({ key: `automation:${subject.project}`, work_title: title, scope: subject.project,
    source: { surface: AUTOMATION_OFFER_SURFACE, title: uiText.text("workbench.automation-adoption.source") }, card }, assertCurrent);
  changeOfferRecord(home, subject, current => ({ result: undefined, next: { ...current, told: [...new Set([...current.told, ...chosen.map(row => row.id)])],
    offered: chosen.map(row => offered(row)!), looked_at: now.toISOString() } }), assertCurrent);
  assertCurrent();
  hooks.notify({ work_id: placed.work_id, title }, chosen.length, `automation:${subject.project}:${chosen.map(row => row.id).sort().join(",")}`);
  return { offered: true, work_id: placed.work_id, count: chosen.length };
}

export function lookedRecently(home: string, subject: Subject, now = Date.now()): boolean {
  const at = readOfferRecord(home, subject).looked_at;
  return at !== null && now - Date.parse(at) < AUTOMATION_OFFER_INTERVAL_MS;
}

// ---- Recommendation entry actions ----

export interface RecommendationEntry {
  readonly service: AutomationRecommender;
  readonly incarnation: string;
  readonly source: Pick<AutomationScanPorts, "directories" | "assertCurrent">;
  readonly files: ActionClient;
  readonly candidates: (caller: ActionCallContext) => ReturnType<AutomationScanPorts["candidates"]>;
  readonly host: HostPersonEntry;
  readonly project: LocalHostProjectReference;
  readonly documentTakers: () => Promise<readonly OnboardingTaker<"documents">[]>;
  readonly home: string;
  readonly assistant?: AutomationOfferHooks;
}

const door = webEntryDoor<RecommendationEntry>("automation-recommendations");
const a = automationRecommendationActions;
const offering = new Set<string>();
const subjectOf = (entry: RecommendationEntry, caller: ActionExecutionContext) => ({
  actor: caller.actor_id, project: entry.project.project_id, incarnation: entry.incarnation,
});

function control(entry: RecommendationEntry, caller: ActionExecutionContext) {
  const assertCurrent = () => { requireSynchronous(caller.assert_authority_current?.()); entry.source.assertCurrent(); };
  return { assertCurrent, beforeEffect: async () => { await caller.beforeEffect(); assertCurrent(); } };
}

function scanAs(entry: RecommendationEntry, caller: ActionExecutionContext, background = false) {
  const assertCurrent = () => { requireSynchronous(caller.assert_authority_current?.()); };
  const fileAction = { ...workspaceReadActions.file, provider_id: HOST_PROVIDER_ID };
  const files = bindActionClient(entry.files, () => ({
    actor_id: caller.actor_id, project_id: caller.project_id, audience: "user", principal: caller.principal, locale: caller.locale,
    permissions: ["workspace:read"], signal: caller.signal, query_only: true, allowed_actions: [fileAction],
    assert_authority_current: assertCurrent,
  }));
  return entry.service.scan(subjectOf(entry, caller), { ...entry.source, locale: caller.locale, signal: caller.signal, background, read: query => files.invoke(fileAction, query),
    candidates: () => entry.candidates(caller) }, { assertCurrent, beforeEffect: caller.beforeEffect });
}

export const automationRecommendationProvider = () => webEntryProvider(AUTOMATION_PROVIDER_ID, "项目自动化建议", [
  door.bind(a.scan, (entry, _input, caller) => scanAs(entry, caller)),
  door.bind(a.offer, async (entry, _input, caller) => {
    if (!entry.assistant) return { offered: false, reason: "no-assistant" };
    if (offersQuiet(entry.home, caller.actor_id)) return { offered: false, reason: "off" };
    const who = subjectOf(entry, caller);
    const key = JSON.stringify([entry.home, who.actor, who.project, who.incarnation]);
    if (offering.has(key) || lookedRecently(entry.home, who)) return { offered: false, reason: "recent" };
    offering.add(key);
    try {
      const report = await scanAs(entry, caller, true), guard = control(entry, caller);
      await guard.beforeEffect();
      if (offersQuiet(entry.home, caller.actor_id)) return { offered: false, reason: "off" };
      return await offerProjectAutomation(entry.home, who, report, entry.assistant, guard.assertCurrent);
    } finally { offering.delete(key); }
  }),
  door.bind(a.offers, (entry, _input, caller) => ({ enabled: !offersQuiet(entry.home, caller.actor_id) })),
  door.bind(a.setOffers, async (entry, input, caller) => {
    const guard = control(entry, caller);
    await guard.beforeEffect();
    setOffersQuiet(entry.home, caller.actor_id, !input.enabled, guard.assertCurrent);
    return { enabled: input.enabled };
  }),
  door.bind(a.preference, (entry, input, caller) => entry.service.change(subjectOf(entry, caller), input, control(entry, caller))),
  door.bind(a.save, (entry, input, caller) => entry.service.save(subjectOf(entry, caller), input.save_token, control(entry, caller),
    (document, guard) => createReport(entry, caller, document, guard, input.plugin_uuid))),
], { owner: "workbench", key: "workbench.provider.automation-adoption" });

export const invokeAutomationRecommendation = door.invoke;

async function createReport(entry: RecommendationEntry, original: ActionExecutionContext,
  input: { title: string; markdown: string; request_id: string }, guard: { beforeEffect(): void | Promise<void>; assertCurrent(): void },
  pluginUuid?: string): Promise<AutomationReportSaveResult> {
  const takers = await entry.documentTakers();
  guard.assertCurrent();
  if (!takers.length) throw new ActionError("actions.service_unavailable", "No document plugin is enabled in this project",
    { text_key: "common.error.document-plugin-required" });
  if (pluginUuid === undefined && takers.length > 1) {
    return { status: "selection_required", candidates: takers.map(taker => ({ plugin_uuid: taker.plugin_id, name: taker.name })) };
  }
  const taker = pluginUuid === undefined ? takers[0]! : takers.find(candidate => candidate.plugin_id === pluginUuid);
  if (!taker) throw new ActionError("actions.input_invalid", "The selected document plugin is unavailable in this project",
    { text_key: "common.error.document-plugin-unavailable" });
  const definition = taker.take;
  const keeper = bindLocalWebAction(entry.host, entry.project, definition, { signal: original.signal, assertCurrent: guard.assertCurrent });
  const request_hash = createHash("sha256").update(JSON.stringify({ title: input.title, markdown: input.markdown })).digest("hex");
  await guard.beforeEffect();
  const output = await keeper.invoke(definition, { request_id: input.request_id, request_hash, title: input.title, markdown: input.markdown },
    { beforeEffect: async () => { await guard.beforeEffect(); }, assert_authority_current: guard.assertCurrent });
  const first = output.parts?.[0];
  if (!first?.subject?.id || !first.open?.id) throw new ActionError("actions.output_invalid", "The document plugin did not return a document link",
    { text_key: "common.error.document-link-unavailable" });
  return { document_id: first.subject.id, open: { surface: first.open.surface, id: first.open.id, title: first.open.title } };
}
