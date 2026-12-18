/**
 * Confined ExtensionHost worker runtime for every shipped official integration (RSS, GitHub, Gmail, and the catalog's services), one factory
 * per plugin: the build bundles each plugin from its own factory, so its bundle carries only its own service's code and words (129-6).
 * Imports ZERO Node filesystem/network/process modules: every account HTTP request runs exclusively through the Host-provided
 * `control.account.request(...)`, keeping credentials strictly in the Host (C-02) and requests confined to Manifest origins (C-04, C-10).
 */
import type { PluginManifest } from "@molis-ai/molis-work-contracts/platform/plugin";
import { accountFetch } from "./account-fetch.js";
import { catalogPlugin } from "./catalog-plugin.js";
import { documentReaders } from "./document-import.js";
import { createGithubIntegrationPlugin, createGithubProvider } from "./services/github/index.js";
import { createGmailIntegrationPlugin, createGmailProvider } from "./services/gmail/index.js";
import { googleDocuments } from "./services/google-drive/document.js";
import { larkDocuments } from "./services/lark-documents.js";
import { notionDocuments } from "./services/notion/document.js";
import { createRssIntegrationPlugin } from "./services/rss/index.js";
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
import googleCalendarActions from "./services/google-calendar/actions.js";
import outlookActions from "./services/outlook/actions.js";
import googleDriveActions from "./services/google-drive/actions.js";
import onedriveActions from "./services/onedrive/actions.js";
import sharepointActions from "./services/sharepoint/actions.js";
import dropboxActions from "./services/dropbox/actions.js";
import boxActions from "./services/box/actions.js";
import notionActions from "./services/notion/actions.js";
import slackActions from "./services/slack/actions.js";
import teamsActions from "./services/teams/actions.js";
import discordActions from "./services/discord/actions.js";
import feishuActions from "./services/feishu/actions.js";
import larkActions from "./services/lark/actions.js";
import wechatActions from "./services/wechat/actions.js";
import zoomActions from "./services/zoom/actions.js";
import gitlabActions from "./services/gitlab/actions.js";
import bitbucketActions from "./services/bitbucket/actions.js";
import vercelActions from "./services/vercel/actions.js";
import cloudflareActions from "./services/cloudflare/actions.js";
import huggingfaceActions from "./services/huggingface/actions.js";
import sentryActions from "./services/sentry/actions.js";
import supabaseActions from "./services/supabase/actions.js";
import linearActions from "./services/linear/actions.js";
import jiraActions from "./services/jira/actions.js";
import confluenceActions from "./services/confluence/actions.js";
import asanaActions from "./services/asana/actions.js";
import clickupActions from "./services/clickup/actions.js";
import mondayActions from "./services/monday/actions.js";
import airtableActions from "./services/airtable/actions.js";
import figmaActions from "./services/figma/actions.js";
import canvaActions from "./services/canva/actions.js";
import salesforceActions from "./services/salesforce/actions.js";
import hubspotActions from "./services/hubspot/actions.js";
import intercomActions from "./services/intercom/actions.js";
import stripeActions from "./services/stripe/actions.js";
import xActions from "./services/x/actions.js";
import linkedinActions from "./services/linkedin/actions.js";

export const createRssPlugin = () => createRssIntegrationPlugin();

export const createGithubPlugin = () => createGithubIntegrationPlugin({
  providerFor: binding => createGithubProvider({
    allowFixture: false,
    resolveToken: async control => (binding.has_account && control.account ? "host-account" : null),
    fetchForCall: accountFetch,
  }),
});

export const createGmailPlugin = () => createGmailIntegrationPlugin({
  providerFor: binding => createGmailProvider({
    allowFixture: false,
    scope: typeof binding.config.scope === "string" ? binding.config.scope : undefined,
    resolveUsableToken: async ({ control }) => binding.has_account && control.account
      ? { ok: true, accessToken: "host-account" }
      : { ok: false, status: "none" },
    fetchForCall: accountFetch,
  }),
});

export const createGoogleCalendarPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, googleCalendar, { actions: googleCalendarActions });
export const createOutlookPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, outlook, { actions: outlookActions });
export const createGoogleDrivePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, googleDrive, { actions: googleDriveActions, documents: documentReaders({ "google-docs": googleDocuments }) });
export const createOnedrivePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, onedrive, { actions: onedriveActions });
export const createSharepointPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, sharepoint, { actions: sharepointActions });
export const createDropboxPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, dropbox, { actions: dropboxActions });
export const createBoxPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, box, { actions: boxActions });
export const createNotionPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, notion, { actions: notionActions, documents: documentReaders({ notion: notionDocuments }) });
export const createSlackPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, slack, { actions: slackActions });
export const createTeamsPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, teams, { actions: teamsActions });
export const createDiscordPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, discord, { actions: discordActions });
export const createFeishuPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, feishu, { actions: feishuActions, documents: documentReaders({ feishu: larkDocuments("feishu") }) });
export const createLarkPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, lark, { actions: larkActions, documents: documentReaders({ lark: larkDocuments("lark") }) });
export const createWechatPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, wechat, { actions: wechatActions });
export const createZoomPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, zoom, { actions: zoomActions });
export const createGitlabPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, gitlab, { actions: gitlabActions });
export const createBitbucketPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, bitbucket, { actions: bitbucketActions });
export const createVercelPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, vercel, { actions: vercelActions });
export const createCloudflarePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, cloudflare, { actions: cloudflareActions });
export const createHuggingfacePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, huggingface, { actions: huggingfaceActions });
export const createSentryPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, sentry, { actions: sentryActions });
export const createSupabasePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, supabase, { actions: supabaseActions });
export const createLinearPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, linear, { actions: linearActions });
export const createJiraPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, jira, { actions: jiraActions });
export const createConfluencePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, confluence, { actions: confluenceActions });
export const createAsanaPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, asana, { actions: asanaActions });
export const createClickupPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, clickup, { actions: clickupActions });
export const createMondayPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, monday, { actions: mondayActions });
export const createAirtablePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, airtable, { actions: airtableActions });
export const createLoomPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, loom);
export const createFigmaPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, figma, { actions: figmaActions });
export const createCanvaPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, canva, { actions: canvaActions });
export const createAdobePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, adobe);
export const createSalesforcePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, salesforce, { actions: salesforceActions });
export const createHubspotPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, hubspot, { actions: hubspotActions });
export const createIntercomPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, intercom, { actions: intercomActions });
export const createStripePlugin = (manifest: PluginManifest) => catalogPlugin(manifest, stripe, { actions: stripeActions });
export const createXPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, x, { actions: xActions });
export const createLinkedinPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, linkedin, { actions: linkedinActions });
export const createBraveSearchPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, braveSearch);
export const createDeepseekSearchPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, deepseekSearch);
export const createTavilyPlugin = (manifest: PluginManifest) => catalogPlugin(manifest, tavily);
