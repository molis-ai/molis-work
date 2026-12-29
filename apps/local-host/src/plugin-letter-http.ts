import { randomUUID } from "node:crypto";
import { type ActionView, ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import type { LocalHostProjectReference } from "@molis-ai/molis-work-contracts/platform/app-host";
import { connectorAccountActions, listConnectorSettingsCards } from "@molis-ai/molis-work-service-connectors";
import { webManagementAuthenticated } from "@molis-ai/molis-work-host-base";
import type { WebRequestContext } from "./web-routing.js";
import { LETTER_SEND, recentLetters, sendLetter } from "./page-letters.js";
import { readPendingSend, REVIEW_OFFER_CHARS } from "./project-review-commands.js";
import { decideFromCard, projectReviewPerson } from "./project-review-entry.js";
import { pageOwnerClient, trustedPluginPage } from "./plugin-connection-slots-http.js";

// The Host half of the letter card (S-plugin-letter-card): the shell draws and edits a letter over a place a plugin's page keeps, and sends it
// only when the person presses Send in the shell. Only the outer document's `x-molis-context-page` reaches this route (the transport guard
// refuses the frame's `x-molis-plugin-page`). The person, the project and the plugin come from the page's authority, never from the body. The
// letter is kept and decided like every other send (page-letters.ts), and goes out as the person's own call of a registered action: the account
// rules, scopes and outcomes are that action's.

const invalid = (message: string) => new ActionError("actions.input_invalid", message, { text_key: "common.error.invalid" });
/** L5: what is left for the rest of an offer beside the letter, whose recipients and subject are in its words as well. */
const OFFER_ROOM = 4_000;
const FIELDS = { read: [], send: ["capability_id", "provider_id", "account", "to", "subject", "text"] } as const;

/** Whether an action sends a plain letter from one of the person's accounts. It is told by what it declares, so no service is named here. */
function sendsLetters({ action }: ActionView): boolean {
  const { properties = {}, required = [] } = action.input_schema as { properties?: Record<string, unknown>; required?: readonly string[] };
  return action.effect === "external_send" && action.account?.send?.encoding === "rfc5322" && action.audiences.includes("user")
    && ["to", "subject", "text"].every(field => Object.hasOwn(properties, field)) && required.every(field => ["to", "subject", "text", "account"].includes(field));
}

/** `POST /api/host/plugin-page-letter`: which mailboxes this letter can go out from, and the sending itself. */
export async function pageLetter(context: WebRequestContext, reference: LocalHostProjectReference | undefined, body: Record<string, unknown>) {
  const { page, project } = trustedPluginPage(context, reference), home = context.serverOptions.homeDirectory;
  if (!home) throw new ActionError("actions.unavailable", "Letter card requires a Home", { text_key: "common.error.unavailable" });
  const operation = body?.operation as keyof typeof FIELDS;
  if (!body || !Object.hasOwn(FIELDS, String(operation))) throw invalid("Unknown letter card operation");
  const fields: readonly string[] = FIELDS[operation];
  if (Object.keys(body).length !== fields.length + 1 || fields.some(field => typeof body[field] !== "string")) throw invalid("Invalid letter card fields");
  await page.beforeEffect();
  const client = await pageOwnerClient(context, project, page), senders = (await client.discover()).filter(sendsLetters);
  if (operation === "read") {
    const titles = new Map((await listConnectorSettingsCards(home)).map(card => [card.connector_id, card.title]));
    const services = senders.map(({ action }) => action.account!.service_id);
    const accounts = await Promise.all(senders.map(async ({ capability_id, provider, action }) => {
      const { service_id, methods } = action.account!;
      return (await client.invoke(connectorAccountActions.list, { service_id, methods: [...methods] }))
        .map(({ account, label }) => ({ capability_id, provider_id: provider.provider_id, service_id, account, label }));
    }));
    return { accounts: accounts.flat(), recent: recentLetters(home, project.project_id, page.plugin_id), services: [...new Set(services)].map(service_id => ({ service_id, title: titles.get(service_id) ?? service_id })) };
  }
  const { capability_id, provider_id, account, to, subject, text } = body as Record<(typeof FIELDS)["send"][number], string>;
  const sender = senders.find(view => view.capability_id === capability_id && view.provider.provider_id === provider_id);
  if (!sender) throw invalid("This action does not send letters");
  if (!to.trim() || !text.trim()) throw invalid("A letter needs a recipient and words");
  // What the person decides on is kept whole (`REVIEW_OFFER_CHARS`); a longer letter is refused in so many words, and stays on the card to be copied.
  if (JSON.stringify([account, to, subject, text, to, subject]).length > REVIEW_OFFER_CHARS - OFFER_ROOM) throw new ActionError("actions.input_too_large", "The letter is too long to be sent from here", { text_key: "workbench.letter-card.too-long" });
  if (!webManagementAuthenticated(context.request)) throw new ActionError("actions.forbidden", "Missing authenticated page identity", { text_key: "common.error.forbidden" });
  const { localHost: host, request, serverOptions } = context, pageCurrent = () => page.assertCurrent();
  const letter = { request_id: randomUUID(), action: { capability_id, provider_id }, input: { account, to: to.trim(), subject, text } };
  await page.beforeEffect();
  const person = await projectReviewPerson({ host, project }, page.signal, pageCurrent);
  await sendLetter(home, { ...letter, project_id: project.project_id, plugin_id: page.plugin_id }, async () => {
    const shown = { action: letter.action, input: letter.input };
    const waits = await readPendingSend(host, project, { action: LETTER_SEND, request_id: letter.request_id }, { caller: person, assertCurrent: pageCurrent });
    await decideFromCard({ host, project, request, pageCurrent, ...(serverOptions.assertAccountCurrent ? { accountCurrent: serverOptions.assertAccountCurrent } : {}) }, shown,
      { reference: waits.reference, choice_id: waits.choice_id, request_key: letter.request_id });
  });
  return { sent: true };
}
