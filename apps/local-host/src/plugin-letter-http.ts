import { type ActionView, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { connectorAccountActions } from "./connectors/actions.js";
import { listConnectorSettingsCards } from "./connectors/directory.js";
import type { WebRequestContext } from "./web-routing.js";
import { pageOwnerClient, scopedContextPage } from "./plugin-connection-slots-http.js";

// The Host half of the letter card (S-plugin-letter-card): the shell draws and edits a letter over a place a plugin's page keeps, and sends it
// only when the person presses Send in the shell. Only the outer document's `x-molis-context-page` reaches this route (the transport guard
// refuses the frame's `x-molis-plugin-page`). The person, the project and the plugin come from the page's authority, never from the body, and
// the send is the person's own call of a registered action: the account rules, scopes and outcomes are that action's.

const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
const FIELDS = { read: [], send: ["capability_id", "provider_id", "account", "to", "subject", "text"] } as const;

/** Whether an action sends a plain letter from one of the person's accounts. It is told by what it declares, so no service is named here. */
function sendsLetters({ action }: ActionView): boolean {
  const { properties = {}, required = [] } = action.input_schema as { properties?: Record<string, unknown>; required?: readonly string[] };
  return action.effect === "external_send" && action.account?.send?.encoding === "rfc5322" && action.audiences.includes("user")
    && ["to", "subject", "text"].every(field => Object.hasOwn(properties, field)) && required.every(field => ["to", "subject", "text", "account"].includes(field));
}

/** `POST /api/host/plugin-page-letter`: which mailboxes this letter can go out from, and the sending itself. */
export async function pageLetter(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const page = scopedContextPage(context, reference), home = context.serverOptions.homeDirectory;
  if (!home) throw new ActionError("actions.unavailable", "Letter card requires a Home", { text_key: "common.error.unavailable" });
  const operation = body?.operation as keyof typeof FIELDS;
  if (!body || !Object.hasOwn(FIELDS, String(operation))) throw invalid("Unknown letter card operation");
  const fields: readonly string[] = FIELDS[operation];
  if (Object.keys(body).length !== fields.length + 1 || fields.some(field => typeof body[field] !== "string")) throw invalid("Invalid letter card fields");
  await page.beforeEffect();
  const client = await pageOwnerClient(context, reference, page), senders = (await client.discover()).filter(sendsLetters);
  if (operation === "read") {
    const titles = new Map((await listConnectorSettingsCards(home)).map(card => [card.connector_id, card.title]));
    const services = senders.map(({ action }) => action.account!.service_id);
    const accounts = await Promise.all(senders.map(async ({ capability_id, provider, action }) => {
      const { service_id, methods } = action.account!;
      return (await client.invoke(connectorAccountActions.list, { service_id, methods: [...methods] }))
        .map(({ account, label }) => ({ capability_id, provider_id: provider.provider_id, service_id, account, label }));
    }));
    return { accounts: accounts.flat(), services: [...new Set(services)].map(service_id => ({ service_id, title: titles.get(service_id) ?? service_id })) };
  }
  const { capability_id, provider_id, account, to, subject, text } = body as Record<(typeof FIELDS)["send"][number], string>;
  const sender = senders.find(view => view.capability_id === capability_id && view.provider.provider_id === provider_id);
  if (!sender) throw invalid("This action does not send letters");
  if (!to.trim() || !text.trim()) throw invalid("A letter needs a recipient and words");
  await page.beforeEffect();
  await client.invoke({ capability_id, provider_id } as never, { account, to: to.trim(), subject, text } as never);
  return { sent: true };
}
