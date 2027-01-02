import type { IntegrationProviderPort, PluginDefinition, PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { definePlugin, objectSchema, pollingSource, serviceSubject } from "@molis-ai/molis-work-plugin-sdk";
import { testPluginUuid } from "./plugin-uuids.js";

/** An outside service with two things to wait for (S-97, 120-4): whatever mentions the person, which Feed has too, and where one ticket stands, which nobody adds as a source. */
export const TRACKER = testPluginUuid("tracker"), TRACKER_ORIGIN = "https://api.tracker.example";
export const mentionReader = serviceSubject("tracker.mention.context", "tracker_mention",
  { title: "Read a mention", description: "Read one mention of the person.", account: { service_id: "tracker", methods: ["token"] } }, async (name, { request }) => {
    const { data } = await request(`/mentions/${encodeURIComponent(name)}`, { response: objectSchema({ text: { type: "string" }, version: { type: "string" } }) });
    return { title: name, content: data.text, revision: data.version };
  });
const ticketReader = serviceSubject("tracker.ticket.context", "tracker_ticket", { title: "Read a ticket", description: "Read one ticket.", account: { service_id: "tracker", methods: ["token"] } }, async name => ({ title: name, content: "", revision: "1" }));

export const trackerManifest = (change: (integrations: NonNullable<PluginManifest["integrations"]>) => NonNullable<PluginManifest["integrations"]> = same => same): PluginManifest => ({
  plugin_uuid: TRACKER, name: "Tracker", publisher: { publisher_id: "example" }, entrypoints: [{ deployment: "local", entrypoint: "./index.js" }],
  permissions: [{ permission: "connections:use", reason: "Read the account" }],
  connection_services: [{ service_id: "tracker", title: "Tracker", summary: "Tickets", group_id: "work", auth_kind: "token", auth: { methods: [{ kind: "token", label: "Key" }] }, origins: [TRACKER_ORIGIN], capabilities: [{ label: "Tickets", fulfillment: "live" }] }],
  integrations: change([{ integration_id: "tracker", kind: "source", service_id: "tracker", messages: [{ kind: "tracker_mention" }] },
    { integration_id: "tracker-ticket", kind: "source", service_id: "tracker", only_messages: true, messages: [{ kind: "tracker_ticket", target: true, states: ["open", "closed"] }] }]),
  actions: [mentionReader.definition, ticketReader.definition], artifacts: { produces: [], consumes: [] }, ui: { contributions: [] },
});

/** `/mentions?since=<n>` lists `{id, text, at}` from the nth on; `/tickets/<id>` says `{state, at}`. */
export function trackerPlugin(): PluginDefinition {
  const manifest = trackerManifest();
  const provider = (ticket: string | undefined): IntegrationProviderPort => ({ type: "tracker",
    async health() { return { ok: true, status: "connected", message: "" }; },
    async sync({ cursor }, control) {
      const told = (cursor as { told?: number } | null)?.told ?? 0, { status, body } = await control.account!.request({ url: `${TRACKER_ORIGIN}${ticket ? `/tickets/${ticket}` : `/mentions?since=${told}`}` });
      if (status === 401) return { ok: false, mode: "live", failure: "needs_auth", message: "" };
      const read = JSON.parse(body) as unknown, item = (id: string, at: string, title: string) => ({ externalId: id, title, summary: "", kind: "message", url: `${TRACKER_ORIGIN}/${id}`, occurredAt: at }) as never as object;
      if (ticket) { const { state, at } = read as { state: string; at: string }; return { ok: true, mode: "live", cursor: { state }, items: (cursor as { state?: string } | null)?.state === state ? [] : [{ ...item(ticket, at, ticket), message: { kind: "tracker_ticket", id: ticket, state } } as never] }; }
      const list = read as { id: string; text: string; at: string }[];
      return { ok: true, mode: "live", cursor: { told: told + list.length }, items: list.map(({ id, text, at }) => ({ ...item(id, at, text), message: { kind: "tracker_mention", id, what: "made" } }) as never) };
    } });
  return definePlugin({ manifest, async start() {
    return { sources: { tracker: pollingSource({ manifest, createProvider: () => provider(undefined) }), "tracker-ticket": pollingSource({ manifest, createProvider: ({ config }) => provider(String((config as { target?: unknown }).target)) }) },
      actions: [mentionReader.handler, ticketReader.handler] };
  } });
}
