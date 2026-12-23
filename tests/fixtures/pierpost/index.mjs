import { definePlugin, objectSchema, serviceAction } from "@molis-ai/molis-work-plugin-sdk";

const pluginId = "7b41d25b-8624-4ead-9efc-e92d60c13957";
const serviceId = "pierpost";
const pageId = pluginId + ".bulletin";

const notice = objectSchema({
  title: { type: "string" },
  body: { type: "string" },
});

const readNotice = serviceAction("pierpost.account.read", {
  title: "Read the current notice",
  title_text: { key: "pierpost.read" },
  description: "Read the current harbor notice from the selected Pierpost account.",
  description_text: { key: "pierpost.summary" },
  effect: "read",
  account: { service_id: serviceId, methods: ["token"] },
  input: objectSchema({}),
  output: objectSchema({ notice }),
}, async (_, { request }) => {
  const result = await request("/bulletin/current", { response: notice });
  return { notice: result.data };
});

const manifest = {
  plugin_uuid: pluginId,
  name: "Pierpost",
  name_text: { key: "pierpost.name" },
  publisher: { publisher_id: "pierpost-example" },
  entrypoints: [{ deployment: "local", entrypoint: "./index.mjs" }],
  permissions: [{
    permission: "connections:use",
    reason: "Read the current harbor notice from the selected Pierpost account.",
    reason_text: { key: "pierpost.summary" },
  }],
  connection_services: [{
    service_id: serviceId,
    title: { key: "pierpost.name" },
    group_id: "work",
    summary: { key: "pierpost.summary" },
    auth_kind: "token",
    auth: { methods: [{ kind: "token", label: { key: "pierpost.token" } }] },
    capabilities: [{ label: { key: "pierpost.read" }, fulfillment: "live" }],
    origins: ["https://pierpost.example.org"],
  }],
  capabilities: { provides: [] },
  artifacts: { produces: [], consumes: [] },
  actions: [readNotice.definition],
  ui: {
    contributions: [pageId],
    locales: { default: "zh", available: ["zh", "en", "ja"], text_prefix: "pierpost" },
    views: [
      { view_id: "directory", slot: "navigator", contribution_id: pageId, title: "Pierpost", title_text: { key: "pierpost.name" }, icon: "book" },
      { view_id: "bulletin", slot: "stage", contribution_id: pageId, title: "Pierpost", title_text: { key: "pierpost.name" } },
    ],
  },
};

const page = {
  descriptor: {
    contribution_id: pageId,
    kind: "primary-page",
    label: "Pierpost",
    slots: [],
    surfaces: [{ surface_id: "workbench", target_slot_id: "workbench.main", format: "declarative-html" }],
  },
};

export default definePlugin({
  manifest,
  async start() {
    return { actions: [readNotice.handler], views: [page] };
  },
});
