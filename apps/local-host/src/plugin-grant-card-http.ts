import { executorProviders } from "@molis-ai/molis-work-service-assistant";
import { characterRefKey, parseCharacterChoiceRef } from "@molis-ai/molis-work-contracts/modules/character-refs";
import { CHARACTER_PLUGIN_ID, characterRoleActions } from "@molis-ai/molis-work-contracts/modules/characters";
import { ActionError, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { capability, permissionScopeKey, subjectKeyOf, unattendedWorkId, type EffectClass } from "@molis-ai/molis-work-contracts/platform/permissions";
import type { UnattendedCoverage, UnattendedUse } from "@molis-ai/molis-work-contracts/platform/plugin";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { canonicalJsonText, compareCodeUnits, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { resolveActionLibraryWords } from "./action-words.js";
import { homePermissionServiceFor } from "./permission-host.js";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";
import { unattendedSubject } from "./plugin-unattended.js";
import { projectContent } from "./unattended-reading.js";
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
export interface GrantCardLine { readonly group: "reads" | "changes" | "model" | "asks"; readonly provider?: string; readonly title?: string; /** The plugin it hands work to, by its name. */ readonly hands?: string; readonly account?: string; /** The role it reads, by the name it is kept under. */ readonly role?: string; readonly about?: string; readonly later?: true; /** Everything of the project the person can see, for the actions named, but for what these plugins keep to the person. */ readonly project?: true; readonly by?: readonly string[]; readonly except?: readonly string[]; /** The permission that stands now does not have it. */ readonly fresh?: true }
export interface GrantCardView { readonly title: string; readonly lines: readonly GrantCardLine[]; readonly shown: unknown }

const isRoleRead = (action: { readonly capability_id?: unknown; readonly provider_id?: unknown }) =>
  action.capability_id === characterRoleActions.content.capability_id && action.provider_id === CHARACTER_PLUGIN_ID;

const isUse = (value: unknown): value is UnattendedUse => isRecord(value) && (value.about === undefined || typeof value.about === "string") && (isRecord(value.action)
  ? typeof value.action.capability_id === "string" && typeof value.action.provider_id === "string" && (value.account === undefined || typeof value.account === "string")
    && (value.role === undefined || isRoleRead(value.action) && parseCharacterChoiceRef(value.role) !== null) : value.kind === "model" || value.kind === "person" || value.kind === "plugin" && typeof value.plugin_id === "string");

/** `POST /api/host/plugin-page-grant`: what the pending command lets run by itself, and the person's press on the card. */
export async function pageGrantCard(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>): Promise<GrantCardView | { decided: true }> {
  const { page, project } = trustedPluginPage(context, reference), { request, localHost: host, serverOptions } = context;
  if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Missing authenticated page identity", { text_key: "common.error.forbidden" });
  const operation = body?.operation as keyof typeof FIELDS;
  if (!body || !Object.hasOwn(FIELDS, String(operation))) throw invalid("Unknown grant card operation");
  const fields: readonly string[] = FIELDS[operation];
  if (Object.keys(body).length !== fields.length + 1 || !fields.every(field => Object.hasOwn(body, field)) || typeof body.action !== "string" || typeof body.request_id !== "string") throw invalid("Invalid grant card fields");
  const assertCurrent = () => {
    serverOptions.assertAccountCurrent?.();
    if (host.lifecycle() !== "running") throw new ActionError("actions.host_closed", "Host is closing", { text_key: "common.error.unavailable" });
    page.assertCurrent();
  };
  await page.beforeEffect();
  const person = await projectReviewPerson({ host, project }, page.signal, assertCurrent), client = await pageOwnerClient(context, project, page);
  // Only to look, and no further than the plugin's own actions and what the person can see: some are there for such work and not to be called directly.
  const work = await pageOwnerClient(context, project, page, { audience: "workflow", delegated_by: page.plugin_id, delegated_audience: "user", allowed_actions: undefined });
  const pending = await readPendingGrant(host, project, { action: { capability_id: body.action, provider_id: page.plugin_id }, request_id: body.request_id }, { caller: person, assertCurrent });
  const { id, title, version, uses } = pending;
  if (![id, title, version].every(value => typeof value === "string") || !id || !version || !Array.isArray(uses) || !uses.every(isUse)) throw invalid("The work to run by itself is not named whole");
  // Of the plugins that can be handed work here now; what one of them may change there is its own settings' and the person's to say.
  const takers = uses.some(use => "kind" in use && use.kind === "plugin") ? executorProviders(await client.discover()) : [];
  const listed = await Promise.all(uses.map(async use => {
    if ("kind" in use && use.kind === "plugin" && !takers.some(taker => taker.plugin_id === use.plugin_id)) throw new ActionError("actions.unavailable", "The plugin this work goes to is not available", { text_key: "workbench.unattended.error.missing" });
    if (!("action" in use)) return { use };
    const direct = await client.discoverOne(use.action), view = !direct?.availability.available && (direct || use.action.provider_id === page.plugin_id) ? await work.discoverOne(use.action) : direct;
    if (!view?.availability.available) throw new ActionError("actions.unavailable", "An action this work uses is not available", { text_key: "workbench.unattended.error.missing" });
    // Nothing that deletes is let run by itself, and nothing asks for it each time either: the kernel refuses it to a workflow (C-08).
    if (view.action.effect === "destructive") throw new ActionError("actions.forbidden", "Work with nobody there never deletes", { text_key: "workbench.unattended.error.deletes" });
    // Read now as the work will read it, so that one that cannot be is said here and not in the morning.
    const role = use.role && (await client.invoke(characterRoleActions.content, { role: use.role })).title;
    return { use, view, role };
  }));
  // An action that uses an account of the person's says which: the step's own, or the only one there is.
  const accounts = listed.map(({ use, view }) => {
    const rows = view?.action.account && cardAccounts(context, page, person, view.action.account);
    if (!rows || !("action" in use)) return undefined;
    const row = use.account ? rows.find(one => one.account === use.account) : rows.length === 1 ? rows[0] : undefined;
    if (!row) throw new ActionError("actions.invalid", "A step does not say which account it uses", { kind: "invalid", text_key: "workbench.unattended.error.account" });
    return row;
  });
  // An action that answers out of what others keep reads what the person can see here: that is a line of its own, and what there is to read is named in the grant.
  const through = listed.flatMap(({ view }) => view && RUNS.has(view.action.effect) && view.action.reads_project ? [view] : []);
  const content = through.length ? projectContent(await client.discover(), project.project_id) : undefined;
  const reads = content?.reads
    .map(({ action: { capability_id, provider_id }, permissions }) => ({ action: { capability_id, provider_id }, permissions: [...permissions].sort() }))
    .sort((left, right) => compareCodeUnits(left.action.provider_id, right.action.provider_id) || compareCodeUnits(left.action.capability_id, right.action.capability_id));
  const apart = content?.apart.map(({ provider }) => provider.provider_id).sort();
  // What the person reads is what is granted: each action with the effect and the permissions it has now, and the account it uses.
  const shown = { id, title, version, uses, ...(reads ? { reads } : {}), ...(apart ? { apart } : {}), as: listed.map(({ view }, index) => view ? { effect: view.action.effect, permissions: [...view.action.permissions].sort(), account: accounts[index]?.account ?? null, ...(view.action.reads_project ? { reads_project: true } : {}) } : null) };
  const service = homePermissionServiceFor(serverOptions.homeDirectory!), scope = { kind: "partition", partitionId: project.project_id } as const, subjectKey = subjectKeyOf(unattendedSubject(unattendedWorkId(page.plugin_id, id)));
  const before = service.listGrantsSync({ scopeKey: permissionScopeKey(scope), subjectKey, capabilityPrefix: capability.runsByItself })[0]?.coverage as UnattendedCoverage | undefined;
  if (operation === "read") {
    const had = before && new Set([...before.uses.map(({ action }) => action), ...before.asks].map(action => `${action.provider_id}\0${action.capability_id}`));
    // In the person's language: a plugin's words come so already, the platform's own actions name theirs apart.
    const words = resolveActionLibraryWords([...listed.flatMap(({ view }) => view ? [view] : []), ...content?.apart ?? []], { host, ...(serverOptions.homeDirectory ? { homeDirectory: serverOptions.homeDirectory } : {}) });
    const ownerOf = (view: ActionView) => words.providers.get(view) ?? view.provider.title, titleOf = (view: ActionView) => words.titles.get(view) ?? view.action.title;
    const project: GrantCardLine[] = content ? [{ group: "reads", project: true, by: [...new Set(through.map(titleOf))], ...(content.apart.length ? { except: content.apart.map(ownerOf) } : {}), ...(before && !before.reads ? { fresh: true as const } : {}) }] : [];
    return { title, shown, lines: [...project, ...listed.map(({ use, view, role }, index) => ({ ...lineOf(use, "kind" in use && use.kind === "plugin" ? { group: "changes", hands: takers.find(taker => taker.plugin_id === use.plugin_id)!.title } : view && { group: groupOf(view), provider: ownerOf(view), title: titleOf(view) }, accounts[index]?.label, role), ...(had && ("action" in use ? !had.has(`${use.action.provider_id}\0${use.action.capability_id}`) : use.kind === "plugin" && !before.hands?.some(one => one.plugin_id === use.plugin_id)) ? { fresh: true as const } : {}) }))] };
  }
  if (typeof body.request_key !== "string") throw invalid("Invalid grant card fields");
  if (!same(body.shown, shown)) throw new ActionError("actions.conflict", "What this work does changed", { text_key: "workbench.project.error.review-changed" });
  await page.beforeEffect();
  assertCurrent();
  const read: GrantShown = { id, title, version, uses };
  await decideFromCard({ host, project, request,
    ...(serverOptions.assertAccountCurrent ? { accountCurrent: serverOptions.assertAccountCurrent } : {}), pageCurrent: page.assertCurrent }, read,
    { reference: pending.reference, choice_id: pending.choice_id, request_key: body.request_key });
  const assertStore = () => { assertCurrent(); person.assert_authority_current?.(); };
  await page.beforeEffect();
  assertStore();
  const coverage: UnattendedCoverage = { plugin_uuid: page.plugin_id, version, uses: listed.flatMap(({ use, view }, index) => "action" in use && view && RUNS.has(view.action.effect)
    ? [{ action: { capability_id: use.action.capability_id, provider_id: use.action.provider_id }, effect: view.action.effect, permissions: [...view.action.permissions], ...(accounts[index] ? { account: accounts[index].account } : {}), ...(use.role && isRoleRead(use.action) ? { role: characterRefKey(use.role) } : {}), ...(view.action.reads_project ? { reads_project: true as const } : {}) }] : []),
    ...(reads ? { reads, apart } : {}), ...(takers.length ? { hands: takers.filter(taker => uses.some(use => "kind" in use && use.kind === "plugin" && use.plugin_id === taker.plugin_id)).map(({ plugin_id, title }) => ({ plugin_id, title })) } : {}),
    asks: listed.flatMap(({ use, view }) => "action" in use && view && !RUNS.has(view.action.effect) ? [{ capability_id: use.action.capability_id, provider_id: use.action.provider_id }] : []) };
  // Written last: until it is, the work is not on, whatever the plugin has noted.
  await service.recordActionGrant(person, { scope, subjectKey, capability: capability.runsByItself, source: "approval_card", subjectLabel: { literal: title }, coverage: { ...coverage } }, assertStore);
  return { decided: true };
}

/** A judgment writes nothing but its own record: to the person it is the model at work. */
const groupOf = ({ action }: ActionView): GrantCardLine["group"] => action.kind === "judgment" ? "model" : action.effect === "read" ? "reads" : action.effect === "local_write" ? "changes" : "asks";

function lineOf(use: UnattendedUse, what: Pick<GrantCardLine, "group" | "provider" | "title" | "hands"> | undefined, account: string | undefined, role: string | undefined): GrantCardLine {
  if ("kind" in use && use.kind === "plugin") return what!;
  const about = use.about && role === undefined ? { about: use.about } : {};
  if (!("action" in use) || !what) return { group: "kind" in use && use.kind === "model" ? "model" : "asks", ...about };
  return { ...what, ...(role === undefined ? {} : { role }), ...about, ...(account ? { account } : {}), ...(use.later ? { later: true as const } : {}) };
}
