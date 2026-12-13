import type { CliAccount } from "@molis-ai/molis-work-contracts/platform/plugin";
import { asRecord } from "./http.js";

const refused = { refused: true } as const;
function account(label: unknown, stable: unknown): CliAccount {
  if (!label || !stable) return refused;
  const part = (value: unknown) => typeof value === "string" || typeof value === "number";
  if (part(stable) || Array.isArray(stable) && stable.every(part)) return { label: String(label), stable };
  return refused;
}

/** Read only the public identity printed by the selected client. Follow-ups are named in its method. */
export function cliAccount(id: string, output: unknown, followUp?: unknown): CliAccount {
  const obj = asRecord(output) ?? {}, data = asRecord(obj.data) ?? obj;
  const text = typeof output === "string" ? output : "";
  switch (id) {
    case "feishu":
    case "lark": {
      const user = asRecord(asRecord(obj.identities)?.user);
      if (obj.brand !== id || user?.available !== true || user.verified !== true || !user.openId || !obj.appId) return refused;
      return account(user.userName || user.openId, [obj.brand, obj.appId, user.openId]);
    }
    case "notion": {
      const bot = asRecord(data.bot);
      return account(bot?.workspace_name || data.name || data.id, data.id && [bot?.workspace_id || "", data.id]);
    }
    case "cloudflare": {
      if (obj.loggedIn !== true) return refused;
      const accounts = Array.isArray(obj.accounts) ? obj.accounts.map(asRecord) : [];
      return account(obj.email || accounts[0]?.name, typeof obj.email === "string" ? obj.email.toLowerCase()
        : obj.authType === "Account API Token" && accounts.length === 1 ? accounts[0]?.id : undefined);
    }
    case "sentry": {
      const origin = "https://sentry.io";
      if (obj.type !== "org-auth-token") return account(obj.email || obj.username || obj.name, obj.id && [origin, obj.id]);
      if (followUp === undefined) return { follow_up: "organizations" };
      const found = Array.isArray(followUp) && followUp.map(asRecord).find(row => row?.slug === obj.organization);
      return found && found.id ? account(obj.organization, [origin, found.id]) : refused;
    }
    case "salesforce": {
      const result = asRecord(asRecord(obj.result)?.body);
      return account(result?.preferred_username || result?.email || result?.user_id,
        result?.user_id && result.organization_id && [result.organization_id, result.user_id]);
    }
    case "jira": {
      // The client prints labelled lines, without a structured status.
      const site = /^\s*Site:\s*(\S+)\s*$/mu.exec(text)?.[1], email = /^\s*Email:\s*(\S+)\s*$/mu.exec(text)?.[1];
      const url = site && URL.parse(site.startsWith("https:") ? site : "https://" + site);
      return account(email, url && email && [url.origin, email.toLowerCase()]);
    }
    case "hubspot": {
      // The client prints labelled lines, without a structured status.
      const user = /^\s*User:\s*(.+)$/mu.exec(text)?.[1]?.trim(), portal = /^\s*Portal:\s*(\d+)\s*$/mu.exec(text)?.[1];
      const key = user === "(HUBSPOT_ACCESS_TOKEN)";
      return account(key ? `HubSpot · ${portal}` : user, portal && user && [portal, key ? "service-key" : user.toLowerCase()]);
    }
  }
  if (text) {
    // Clients with no JSON identity print a single name or a labelled line. Ambiguous answers cannot bind an account.
    const lines = text.split(/\r?\n/u).map(line => line.trim()).filter(Boolean);
    const prefix = /^(?:username|user|email|logged in as)\s*:\s*/iu;
    const names = lines.filter(line => prefix.test(line));
    const label = names.length === 1 ? names[0]!.replace(prefix, "") : lines.length === 1 ? lines[0] : undefined;
    return account(label, label);
  }
  return account(data.login || data.username || data.email || data.name || data.id, data.id || data.user_id || data.login || data.username || data.email);
}
