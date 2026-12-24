import { ActionError, actionFieldItemsSchema, actionFieldLabel, actionFieldOptions, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { providerTextOwner, resolveManifestText, t as uiText, tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { listActionAccounts } from "@molis-ai/molis-work-service-connectors";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";
import { readPendingSend, type SendShown } from "./project-review-commands.js";
import { decideFromCard, projectReviewPerson } from "./project-review-entry.js";
import { actionProviderReaders, manifestWordResolver } from "./ui-text-provider.js";
import type { WebRequestContext } from "./web-routing.js";

// The Host half of the send card (S-plugin-send-card): what a plugin's command would send (`trusted_send`) is read out of the frozen command here
// and drawn by the shell over a place the plugin's page keeps. Only the outer document's `x-molis-context-page` reaches this route (the transport
// guard refuses the frame's `x-molis-plugin-page`). The page names its own command and the request that waits; the person, the project and the
// plugin come from the page's authority, and what is sent has to be, word for word, what the card had on it.

const FIELDS = { read: ["action", "request_id"], send: ["action", "request_id", "sends", "input", "request_key"] } as const;
const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
const same = (left: unknown, right: unknown) => canonicalJsonText(left) === canonicalJsonText(right);

/**
 * One line of the card: where its value stands in what is sent, and what it is called. `text` is written by the person, as many lines as it
 * takes; `line` on one line. `fact` is what the declaration says is not for the person to change here (`readOnly`), such as where it goes; anything
 * else is `fixed`, in the words of its declaration where it has any. Together they show all that is sent.
 */
export interface SendCardRow {
  readonly at: readonly (string | number)[];
  readonly label: string;
  readonly kind: "text" | "line" | "fact" | "fixed";
  readonly words?: string;
  /** It cannot go out blank. */
  readonly needed?: true;
}

type FieldSchema = Parameters<typeof actionFieldLabel>[1] & { readonly properties?: Record<string, FieldSchema>; readonly contentMediaType?: unknown; readonly readOnly?: unknown; readonly minLength?: unknown; readonly pattern?: unknown };
/** Written as Markdown, or already longer than a line. */
const writtenLong = (schema: FieldSchema | undefined, value: string) => schema?.contentMediaType === "text/markdown" || value.includes("\n") || value.length > 56;

/** The rows of what is sent, field by field; a list of things each with a text of its own, such as a review's comments, thing by thing. */
export function sendCardRows(input: Record<string, unknown>, properties: Record<string, FieldSchema>, readTitle: (title: TextRef) => string | undefined): SendCardRow[] {
  const labelOf = (name: string, schema: FieldSchema | undefined) => actionFieldLabel(name, schema, tryUiText, readTitle);
  const chosen = (schema: FieldSchema | undefined, value: unknown) => typeof value === "boolean" ? uiText.text(value ? "common.generated.yes" : "common.generated.no") : actionFieldOptions(schema, tryUiText, readTitle)?.find(option => option.value === value)?.label;
  const row = (at: SendCardRow["at"], label: string, schema: FieldSchema | undefined, value: unknown): SendCardRow => {
    const words = chosen(schema, value);
    if (schema?.readOnly === true && (typeof value === "string" || typeof value === "number")) return { at, label, kind: "fact", ...(words === undefined ? {} : { words }) };
    if (typeof value !== "string" || words !== undefined) return { at, label, kind: "fixed", ...(words === undefined ? {} : { words }) };
    return { at, label, kind: writtenLong(schema, value) ? "text" : "line", ...(schema?.minLength !== undefined || schema?.pattern !== undefined ? { needed: true as const } : {}) };
  };
  return Object.entries(input).flatMap(([name, value]) => {
    const schema = properties[name], parts = (actionFieldItemsSchema(schema) as FieldSchema | undefined)?.properties ?? {};
    const text = Object.keys(parts).find(part => parts[part]?.contentMediaType === "text/markdown");
    if (!Array.isArray(value) || text === undefined || !value.every((item): item is Record<string, unknown> => isRecord(item) && typeof item[text] === "string")) return [row([name], labelOf(name, schema), schema, value)];
    return value.map((item, index) => row([name, index, text], Object.entries(item).filter(([part]) => part !== text).map(([part, said]) => chosen(parts[part], said) ?? (typeof said === "string" ? said : JSON.stringify(said))).join(" · "), parts[text], item[text]));
  });
}

/** What the card shows of one send. Titles are the ones of the action that sends, never the asking plugin's. */
export interface SendCardView {
  readonly sends: ExactActionReference;
  readonly title: string;
  readonly provider: string;
  readonly input: Record<string, unknown>;
  readonly rows: readonly SendCardRow[];
  /** The word on its button, when it is not “send”. */
  readonly press?: string;
  /** The accounts it can go out from; none given when the action uses no account of the person's. */
  readonly accounts?: readonly { readonly account: string; readonly label: string }[];
}

/** The accounts an action of a card can use for the page's plugin, the one the person chose for it first. */
export function cardAccounts({ localHost: host, serverOptions }: WebRequestContext, page: ReturnType<typeof trustedPluginPage>["page"], person: Awaited<ReturnType<typeof projectReviewPerson>>, account: NonNullable<ActionView["action"]["account"]>) {
  const { plugin_id, install_id, manifest } = page.connectionInstallation(), home = serverOptions.homeDirectory, assertActive = () => { serverOptions.assertAccountCurrent?.(); page.assertCurrent(); };
  const caller = { ...person, host_plugin: { plugin_id, install_id, actor_id: person.actor_id, project_id: person.project_id ?? null, declaration: { manifest }, assertActive } };
  return home === undefined ? [] : listActionAccounts(home, caller, account, host.permissions?.service).map(row => ({ account: row.account, label: row.label }));
}

/** The words of an action's owner, read from its files in the person's language. */
function titleReader(host: WebRequestContext["localHost"], { provider }: ActionView) {
  const resolve = manifestWordResolver(provider.plugin_id === undefined ? null : actionProviderReaders(() => undefined, host.shelf)(provider.plugin_id));
  return (title: TextRef) => resolveManifestText(providerTextOwner(provider), "", title, resolve) || undefined;
}
export const actionTitleOf = (host: WebRequestContext["localHost"], view: ActionView, read = titleReader(host, view)): string => view.action.title_text && read(view.action.title_text) || view.action.title;

/** `POST /api/host/plugin-page-send`: what the pending command sends, and the person's press on the card. */
export async function pageSendCard(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>): Promise<SendCardView | { decided: true }> {
  const { page, project } = trustedPluginPage(context, reference), { request, localHost: host, serverOptions } = context;
  if (!webManagementAuthenticated(request)) throw new ActionError("actions.forbidden", "Missing authenticated page identity", { text_key: "common.error.forbidden" });
  const operation = body?.operation as keyof typeof FIELDS;
  if (!body || !Object.hasOwn(FIELDS, String(operation))) throw invalid("Unknown send card operation");
  const fields: readonly string[] = FIELDS[operation];
  if (Object.keys(body).length !== fields.length + 1 || !fields.every(field => Object.hasOwn(body, field)) || typeof body.action !== "string" || typeof body.request_id !== "string") throw invalid("Invalid send card fields");
  const assertCurrent = () => { serverOptions.assertAccountCurrent?.(); page.assertCurrent(); };
  await page.beforeEffect();
  const person = await projectReviewPerson({ host, project }, page.signal, assertCurrent), client = await pageOwnerClient(context, project, page);
  const lookup = { action: { capability_id: body.action, provider_id: page.plugin_id }, request_id: body.request_id };
  const sender = async (sends: ExactActionReference): Promise<ActionView> => {
    const view = await client.discoverOne(sends);
    if (!view?.availability.available || view.action.effect !== "external_send") throw new ActionError("actions.unavailable", "This action does not send now", { text_key: "common.error.unavailable" });
    return view;
  };
  const usable = (account: NonNullable<ActionView["action"]["account"]>) => cardAccounts(context, page, person, account);
  if (operation === "read") {
    const pending = await readPendingSend(host, project, lookup, { caller: person, assertCurrent }), view = await sender(pending.action), { account } = view.action;
    if (!isRecord(pending.input)) throw invalid("A send carries named fields");
    const { properties = {} } = view.action.input_schema as { properties?: Record<string, FieldSchema> }, readTitle = titleReader(host, view);
    const press = view.action.press_text && readTitle(view.action.press_text);
    return { sends: pending.action, title: actionTitleOf(host, view, readTitle), provider: view.provider.title, input: pending.input,
      rows: sendCardRows(pending.input, properties, readTitle), ...(press ? { press } : {}),
      // As the page's plugin reaches them, since it sends: one it may not use is not offered, and the one chosen for it comes first.
      ...(account ? { accounts: usable(account) } : {}) };
  }
  const shown = { action: body.sends, input: body.input } as SendShown;
  if (!isRecord(shown.input) || typeof body.request_key !== "string") throw invalid("Invalid send card fields");
  const view = await sender(shown.action);
  // The account it leaves from is on the card and in what is approved, so another one connected meanwhile is never taken instead.
  if (view.action.account && typeof shown.input.account !== "string") throw invalid("A send names the account it leaves from");
  const pending = await readPendingSend(host, project, { ...lookup, draft: { input: shown.input } }, { caller: person, assertCurrent });
  if (!same({ action: pending.action, input: pending.input }, shown)) throw new ActionError("actions.conflict", "What waits to be sent changed", { text_key: "workbench.project.error.review-changed" });
  await page.beforeEffect();
  await decideFromCard({ host, project, request, ...(serverOptions.cloudImLease ? { lease: serverOptions.cloudImLease } : {}),
    ...(serverOptions.assertAccountCurrent ? { accountCurrent: serverOptions.assertAccountCurrent } : {}), pageCurrent: page.assertCurrent }, shown,
    { reference: pending.reference, choice_id: pending.choice_id, request_key: body.request_key });
  return { decided: true };
}
