import { setupLinksFor } from "./setup-links.js";
import { SERVICE_TRAITS } from "./service-traits.js";
import type { CatalogConnectorSpec, CatalogServiceSpec } from "./types.js";
import { braveSearch, deepseekSearch, tavily } from "./web-search.js";
import googleCalendar from "./services/google-calendar/spec.js";
import outlook from "./services/outlook/spec.js";
import googleDrive from "./services/google-drive/spec.js";
import onedrive from "./services/onedrive/spec.js";
import sharepoint from "./services/sharepoint/spec.js";
import dropbox from "./services/dropbox/spec.js";
import box from "./services/box/spec.js";
import notion from "./services/notion/spec.js";
import slack from "./services/slack/spec.js";
import teams from "./services/teams/spec.js";
import discord from "./services/discord/spec.js";
import feishu from "./services/feishu/spec.js";
import lark from "./services/lark/spec.js";
import wechat from "./services/wechat/spec.js";
import zoom from "./services/zoom/spec.js";
import gitlab from "./services/gitlab/spec.js";
import bitbucket from "./services/bitbucket/spec.js";
import vercel from "./services/vercel/spec.js";
import cloudflare from "./services/cloudflare/spec.js";
import huggingface from "./services/huggingface/spec.js";
import sentry from "./services/sentry/spec.js";
import supabase from "./services/supabase/spec.js";
import linear from "./services/linear/spec.js";
import jira from "./services/jira/spec.js";
import confluence from "./services/confluence/spec.js";
import asana from "./services/asana/spec.js";
import clickup from "./services/clickup/spec.js";
import monday from "./services/monday/spec.js";
import airtable from "./services/airtable/spec.js";
import loom from "./services/loom/spec.js";
import figma from "./services/figma/spec.js";
import canva from "./services/canva/spec.js";
import adobe from "./services/adobe/spec.js";
import salesforce from "./services/salesforce/spec.js";
import hubspot from "./services/hubspot/spec.js";
import intercom from "./services/intercom/spec.js";
import stripe from "./services/stripe/spec.js";
import x from "./services/x/spec.js";
import linkedin from "./services/linkedin/spec.js";

/** A service's entry as the catalog lists it: its own (`services/<service>/spec.ts`), with the traits and setup links its Manifest declares. */
function connector<const Id extends string>(id: Id, entry: CatalogServiceSpec & { readonly id: NoInfer<Id> }): CatalogConnectorSpec & { id: Id } {
  return { ...SERVICE_TRAITS[id], ...entry, setup_links: setupLinksFor(id) };
}

/**
 * Every service in the catalog, listed under its id (the translation check reads the ids here for each service's words,
 * `providers/<id>/locales`). The web search services are written in web-search.ts (§13.7). A service's plugin bundles only its own
 * entry, never this list (plugin.ts).
 */
const CATALOG = [
  connector("google-calendar", googleCalendar),
  connector("outlook", outlook),
  connector("google-drive", googleDrive),
  connector("onedrive", onedrive),
  connector("sharepoint", sharepoint),
  connector("dropbox", dropbox),
  connector("box", box),
  connector("notion", notion),
  connector("slack", slack),
  connector("teams", teams),
  connector("discord", discord),
  connector("feishu", feishu),
  connector("lark", lark),
  connector("wechat", wechat),
  connector("zoom", zoom),
  connector("gitlab", gitlab),
  connector("bitbucket", bitbucket),
  connector("vercel", vercel),
  connector("cloudflare", cloudflare),
  connector("huggingface", huggingface),
  connector("sentry", sentry),
  connector("supabase", supabase),
  connector("linear", linear),
  connector("jira", jira),
  connector("confluence", confluence),
  connector("asana", asana),
  connector("clickup", clickup),
  connector("monday", monday),
  connector("airtable", airtable),
  connector("loom", loom),
  connector("figma", figma),
  connector("canva", canva),
  connector("adobe", adobe),
  connector("salesforce", salesforce),
  connector("hubspot", hubspot),
  connector("intercom", intercom),
  connector("stripe", stripe),
  connector("x", x),
  connector("linkedin", linkedin),
  connector("brave-search", braveSearch),
  connector("deepseek-search", deepseekSearch),
  connector("tavily", tavily),
];

export type CatalogConnectorId = typeof CATALOG[number]["id"];
export const CATALOG_CONNECTORS: readonly (CatalogConnectorSpec & { id: CatalogConnectorId })[] = CATALOG;

const BY_ID = new Map<string, typeof CATALOG_CONNECTORS[number]>(CATALOG_CONNECTORS.map((entry) => [entry.id, entry]));

export function getCatalogSpec(id: string): typeof CATALOG_CONNECTORS[number] {
  const spec = BY_ID.get(id);
  if (!spec) throw new Error(`unsupported_catalog_connector:${id}`);
  return spec;
}

export function catalogConnectorIds(): readonly string[] {
  return CATALOG_CONNECTORS.map((entry) => entry.id);
}
