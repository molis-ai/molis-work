import type { PluginUuid } from "@molis-ai/molis-work-contracts/platform/plugin-identity";

/**
 * Each catalog connector is a plugin of its own and holds a fixed UUID (batch 113 W1-c). The catalog writes it here once rather than
 * deriving it from the connector id, so renaming a connector never changes which plugin it is.
 */
export const CATALOG_PLUGIN_UUIDS: Readonly<Record<string, PluginUuid>> = {
  adobe: "c5b11601-93ec-42d1-beb8-81e810e673de",
  airtable: "9a07a30c-cc00-432b-aba5-d6939e1392c3",
  asana: "e13d1e0b-e5de-4316-bf55-485216f244a2",
  bitbucket: "e66a8469-ade7-492c-9402-57ab9c204a1a",
  box: "9bc53ba6-3b72-4ca1-879f-6d53a723ad11",
  "brave-search": "095c4e7c-405d-4d84-a518-90b46a381532",
  canva: "6dc9acaf-114d-4844-8a69-62340855497a",
  clickup: "53f66fd0-d205-4d48-9d95-e6cfb0c90d21",
  cloudflare: "721b0957-0220-4f6a-84ad-dcf67e5d34df",
  confluence: "0b7c6fc7-7c69-4473-9243-e7ab05edb9e8",
  "deepseek-search": "3367eca3-492e-40a1-960b-4a4282116ad9",
  discord: "db1dd390-e7b4-4453-8ee1-0bbc9270c548",
  dropbox: "2f165fab-7877-43f1-8028-2516e71e3bff",
  feishu: "072ad8de-ad8e-47cc-aed1-c498d7817487",
  figma: "3979422d-6ed6-45c1-9c65-6ab98eeb183b",
  gitlab: "8ec73dcc-695e-4f2b-a589-a873223a5ecd",
  "google-calendar": "abf9b8c3-3160-4938-ba0a-ee81c0d1180b",
  "google-drive": "edecb1ed-0d50-4b19-934e-6c615cb09397",
  hubspot: "b1f17fcb-e49d-4073-a765-274619d52eba",
  huggingface: "f1e01d7d-e0dc-4b3a-8ce4-6e3b0bdc7679",
  intercom: "63b23dc4-5a96-4ac4-9100-862786194a07",
  jira: "4714ab28-e190-42f8-ac23-ce576136ddd7",
  lark: "cb0f8d0e-0e49-4b43-a893-6385488e30fb",
  linear: "cde054a0-2cc9-4921-aaf3-5bdcd928fb53",
  linkedin: "c7cb76ba-8dfe-4598-aeab-3669224d4b77",
  loom: "5fde6e3b-08f6-4b8c-b00b-6a490a7c8515",
  monday: "6fb37d2d-b903-4e2d-aa83-c9140b2c4500",
  notion: "75e55aa9-bc35-4d63-bdbd-cf188edf985b",
  onedrive: "a949ff7a-c3fa-41f7-8ffa-064194742dc1",
  outlook: "a688945d-0ae3-4b58-8461-6c3c31b7ffae",
  salesforce: "3fd46833-bbea-4274-a1c2-4c08bbb163c7",
  sentry: "b3f5cff3-ef23-4360-844c-075668ff9f40",
  sharepoint: "8d3fc347-81d8-4ab7-9450-f9c9429af131",
  slack: "878a410b-41a8-495b-8366-727dc5ad7432",
  stripe: "4848c7e1-507f-4622-9885-a525bdb07220",
  supabase: "74a19c1b-b3ed-4089-870a-762768491521",
  tavily: "f6cd2458-347f-4775-9232-5d21bd60ab63",
  teams: "a8bdf260-16a6-4356-abdb-39646f4a5e3a",
  vercel: "0662db99-b6a7-4465-82d1-ed746055e453",
  wechat: "92d1dc47-57fd-4fb0-99f6-8203adc62a06",
  x: "a5800eba-d0ac-4438-9cd8-d206aee04a44",
  zoom: "86b6be7a-3a16-4fa8-8acb-534015d67351",
};

/** The fixed UUID of the plugin a catalog connector is. */
export function catalogPluginUuid(connectorId: string): PluginUuid {
  const uuid = CATALOG_PLUGIN_UUIDS[connectorId];
  if (!Object.hasOwn(CATALOG_PLUGIN_UUIDS, connectorId) || !uuid) throw new Error(`unsupported_catalog_connector:${connectorId}`);
  return uuid;
}
