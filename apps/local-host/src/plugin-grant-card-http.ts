import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, permissionScopeKey, subjectKeyOf, type EffectClass } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UnattendedCoverage, UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { resolveActionLibraryWords } from "./action-words.js";
import { homePermissionServiceFor } from "./permission-host.js";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";
import { unattendedSubject } from "./plugin-unattended.js";
import { readPendingGrant, type GrantShown } from "./project-review-commands.js";
import { decideFromCard, projectReviewPerson } from "./project-review-entry.js";
import { cardAccounts } from "./plugin-send-card-http.js";
import type { WebRequestContext } from "./web-routing.js";

// The Host half of the card for work with nobody there (S-unattended-work), beside the send card: what the plugin's command would let run
// (`trusted_grant`) is read out of the frozen command here, each action is named and judged by its owner's own declaration, and the grant is
// written here once the command succeeded. The page names its own command and the request that waits, and never sees or says what is granted.

const FIELDS = { read: ["action", "request_id"], allow: ["action", "request_id", "shown", "request_key"] } as const;
const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
const same = (left: unknown, right: unknown) => canonicalJsonText(left) === canonicalJsonText(right);
/** Read, change on this computer: what the person can let run. Anything else stops there for them. */
const RUNS: ReadonlySet<EffectClass> = new Set(["read", "local_write"]);

/** One line of the card. `reads` and `changes` run by themselves; `asks` waits for the person each time. */
export interface GrantCardLine { readonly group: "reads" | "changes" | "model" | "asks"; readonly provider?: string; readonly title?: string; readonly account?: string; readonly about?: string; readonly later?: true; /** The permission that stands now does not have it. */ readonly fresh?: true }
export interface GrantCardView { readonly title: string; readonly lines: readonly GrantCardLine[]; readonly shown: unknown }

const isUse = (value: unknown): value is UnattendedUse => isRecord(value) && (value.about === undefined || typeof value.about === "string") && (isRecord(value.action)
  ? typeof value.action.capability_id === "string" && typeof value.action.provider_id === "string" && (value.account === undefined || typeof value.account === "string") : value.kind === "model" || value.kind === "person");

/** `POST /api/host/plugin-page-grant`: what the pending command lets run by itself, and the person's press on the card. */
export async function pageGrantCard(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>): Promise<GrantCardView | { decided: true }> {
  const { page, project } = trustedPluginPage(context, reference), { request, localHost: host, serverOptions } = context;
  if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Missing authenticated page identity", { text_key: "common.error.forbidden" });
  const operation = body?.operation as keyof typeof FIELDS;
  if (!body || !Object.hasOwn(FIELDS, String(operation))) throw invalid("Unknown grant card operation");
  const fields: readonly string[] = FIELDS[operation];
  if (Object.keys(body).length !== fields.length + 1 || !fields.every(field => Object.hasOwn(body, field)) || typeof body.action !== "string" || typeof body.request_id !== "string") throw invalid("Invalid grant card fields");
  const assertCurrent = () => { serverOptions.assertAccountCurrent?.(); page.assertCurrent(); };
  await page.beforeEffect();
  const person = await projectReviewPerson({ host, project }, page.signal, assertCurrent), client = await pageOwnerClient(context, project, page);
  // Only to look, and no further than the plugin's own actions and what the person can see: some are there for such work and not to be called directly.
  const work = await pageOwnerClient(context, project, page, { audience: "workflow", delegated_by: page.plugin_id, delegated_audience: "user", allowed_actions: undefined });
  const pending = await readPendingGrant(host, project, { action: { capability_id: body.action, provider_id: page.plugin_id }, request_id: body.request_id }, { caller: person, assertCurrent });
  const { id, title, version, uses } = pending;
  if (![id, title, version].every(value => typeof value === "string") || !id || !version || !Array.isArray(uses) || !uses.every(isUse)) throw invalid("The work to run by itself is not named whole");
  const listed = await Promise.all(uses.map(async use => {
    if (!("action" in use)) return { use };
    const direct = await client.discoverOne(use.action), view = !direct?.availability.available && (direct || use.action.provider_id === page.plugin_id) ? await work.discoverOne(use.action) : direct;
    if (!view?.availability.available) throw new ActionError("actions.unavailable", "An action this work uses is not available", { text_key: "workbench.unattended.error.missing" });
    // Nothing that deletes is let run by itself, and nothing asks for it each time either: the kernel refuses it to a workflow (C-08).
    if (view.action.effect === "destructive") throw new ActionError("actions.forbidden", "Work with nobody there never deletes", { text_key: "workbench.unattended.error.deletes" });
    return { use, view };
  }));
  // An action that uses an account of the person's says which: the step's own, or the only one there is.
  const accounts = listed.map(({ use, view }) => {
    const rows = view?.action.account && cardAccounts(context, page, person, view.action.account);
    if (!rows || !("action" in use)) return undefined;
    const row = use.account ? rows.find(one => one.account === use.account) : rows.length === 1 ? rows[0] : undefined;
    if (!row) throw new ActionError("actions.invalid", "A step does not say which account it uses", { kind: "invalid", text_key: "workbench.unattended.error.account" });
    return row;
  });
  // What the person reads is what is granted: each action with the effect and the permissions it has now, and the account it uses.
  const shown = { id, title, version, uses, as: listed.map(({ view }, index) => view ? { effect: view.action.effect, permissions: [...view.action.permissions].sort(), account: accounts[index]?.account ?? null } : null) };
  const service = homePermissionServiceFor(serverOptions.homeDirectory!), scope = { kind: "partition", partitionId: project.project_id } as const, subjectKey = subjectKeyOf(unattendedSubject(id));
  const [held] = service.listGrantsSync({ scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: capability.runsByItself }), before = held?.coverage as UnattendedCoverage | undefined;
  if (operation === "read") {
    const had = before && new Set([...before.uses.map(({ action }) => action), ...before.asks].map(action => `${action.provider_id}\0${action.capability_id}`));
    // In the person's language: a plugin's words come so already, the platform's own actions name theirs apart.
    const words = resolveActionLibraryWords(listed.flatMap(({ view }) => view ? [view] : []), { host, ...(serverOptions.homeDirectory ? { homeDirectory: serverOptions.homeDirectory } : {}) });
    const named = (view: ActionView | undefined) => view && { provider: words.providers.get(view) ?? view.provider.title, title: words.titles.get(view) ?? view.action.title };
    return { title, shown, lines: listed.map(({ use, view }, index) => ({ ...lineOf(use, view, accounts[index]?.label), ...named(view), ...(had && "action" in use && !had.has(`${use.action.provider_id}\0${use.action.capability_id}`) ? { fresh: true as const } : {}) })) };
  }
  if (typeof body.request_key !== "string") throw invalid("Invalid grant card fields");
  if (!same(body.shown, shown)) throw new ActionError("actions.conflict", "What this work does changed", { text_key: "workbench.project.error.review-changed" });
  if (held && before?.plugin_uuid !== page.plugin_id) throw new ActionError("actions.conflict", "Another plugin's work has this id", { text_key: "common.error.conflict" });
  await page.beforeEffect();
  const read: GrantShown = { id, title, version, uses };
  await decideFromCard({ host, project, request, ...(serverOptions.cloudImLease ? { lease: serverOptions.cloudImLease } : {}),
    ...(serverOptions.assertAccountCurrent ? { accountCurrent: serverOptions.assertAccountCurrent } : {}), pageCurrent: page.assertCurrent }, read,
    { reference: pending.reference, choice_id: pending.choice_id, request_key: body.request_key });
  const coverage: UnattendedCoverage = { plugin_uuid: page.plugin_id, version, uses: listed.flatMap(({ use, view }, index) => "action" in use && view && RUNS.has(view.action.effect)
    ? [{ action: { capability_id: use.action.capability_id, provider_id: use.action.provider_id }, effect: view.action.effect, permissions: [...view.action.permissions], ...(accounts[index] ? { account: accounts[index].account } : {}) }] : []),
    asks: listed.flatMap(({ use, view }) => "action" in use && view && !RUNS.has(view.action.effect) ? [{ capability_id: use.action.capability_id, provider_id: use.action.provider_id }] : []) };
  // Written last: until it is, the work is not on, whatever the plugin has noted.
  await service.recordActionGrant(person, { scope, subjectKey, capability: capability.runsByItself, source: "approval_card", subjectLabel: { literal: title }, coverage: { ...coverage } });
  return { decided: true };
}

function lineOf(use: UnattendedUse, view: ActionView | undefined, account: string | undefined): GrantCardLine {
  const about = use.about ? { about: use.about } : {};
  if (!("action" in use) || !view) return { group: "kind" in use && use.kind === "model" ? "model" : "asks", ...about };
  // A judgment writes nothing but its own record: to the person it is the model at work.
  return { group: view.action.kind === "judgment" ? "model" : view.action.effect === "read" ? "reads" : view.action.effect === "local_write" ? "changes" : "asks", provider: view.provider.title, title: view.action.title, ...about,
    ...(account ? { account } : {}), ...(use.later ? { later: true as const } : {}) };
}
