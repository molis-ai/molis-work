import { ActionError, actionFieldLabel, type ActionView, type ExactActionReference } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import { canonicalJsonText, isRecord } from "@molis-ai/molis-work-plugin-sdk";
import { tryUiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { connectorAccountActions } from "@molis-ai/molis-work-service-connectors";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";
import { readPendingSend, type SendShown } from "./project-review-commands.js";
import { decideFromSendCard, projectReviewPerson } from "./project-review-entry.js";
import type { WebRequestContext } from "./web-routing.js";

// The Host half of the send card (S-plugin-send-card): what a plugin's command would send (`trusted_send`) is read out of the frozen command here
// and drawn by the shell over a place the plugin's page keeps. Only the outer document's `x-molis-context-page` reaches this route (the transport
// guard refuses the frame's `x-molis-plugin-page`). The page names its own command and the request that waits; the person, the project and the
// plugin come from the page's authority, and what is sent has to be, word for word, what the card had on it.

const FIELDS = { read: ["action", "request_id"], send: ["action", "request_id", "sends", "input", "request_key"] } as const;
const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
const same = (left: unknown, right: unknown) => canonicalJsonText(left) === canonicalJsonText(right);

/** What the card shows of one send. Titles are the ones of the action that sends, never the asking plugin's. */
export interface SendCardView {
  readonly sends: ExactActionReference;
  readonly title: string;
  readonly provider: string;
  readonly input: Record<string, unknown>;
  readonly labels: Readonly<Record<string, string>>;
  /** The accounts it can go out from; none given when the action uses no account of the person's. */
  readonly accounts?: readonly { readonly account: string; readonly label: string }[];
}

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
  if (operation === "read") {
    const pending = await readPendingSend(host, project, lookup, { caller: person, assertCurrent }), view = await sender(pending.action), { account } = view.action;
    if (!isRecord(pending.input)) throw invalid("A send carries named fields");
    const { properties = {} } = view.action.input_schema as { properties?: Record<string, Parameters<typeof actionFieldLabel>[1]> };
    return { sends: pending.action, title: view.action.title, provider: view.provider.title, input: pending.input,
      labels: Object.fromEntries(Object.keys(pending.input).map(name => [name, actionFieldLabel(name, properties[name], tryUiText)])),
      ...(account ? { accounts: (await client.invoke(connectorAccountActions.list, { service_id: account.service_id, methods: [...account.methods] })).map(row => ({ account: row.account, label: row.label })) } : {}) };
  }
  const shown = { action: body.sends, input: body.input } as SendShown;
  if (!isRecord(shown.input) || typeof body.request_key !== "string") throw invalid("Invalid send card fields");
  const view = await sender(shown.action);
  // The account it leaves from is on the card and in what is approved, so another one connected meanwhile is never taken instead.
  if (view.action.account && typeof shown.input.account !== "string") throw invalid("A send names the account it leaves from");
  const pending = await readPendingSend(host, project, { ...lookup, draft: { input: shown.input } }, { caller: person, assertCurrent });
  if (!same({ action: pending.action, input: pending.input }, shown)) throw new ActionError("actions.conflict", "What waits to be sent changed", { text_key: "workbench.project.error.review-changed" });
  await page.beforeEffect();
  await decideFromSendCard({ host, project, request, ...(serverOptions.cloudImLease ? { lease: serverOptions.cloudImLease } : {}),
    ...(serverOptions.assertAccountCurrent ? { accountCurrent: serverOptions.assertAccountCurrent } : {}), pageCurrent: page.assertCurrent }, shown,
    { reference: pending.reference, choice_id: pending.choice_id, request_key: body.request_key });
  return { decided: true };
}
