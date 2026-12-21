import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { hostRecoveryPages, type OwnerUnavailableCard } from "./workbench-renderer.js";
import { isHomePluginStoreRefusal } from "./home-plugin-store.js";
import { describeUnavailable, diagnosticId, storeRefusal, type UnavailableOwner } from "./home-unavailable-owners.js";
import type { MolisWorkProjectCatalog } from "./project-catalog.js";
import type { ProjectPluginMembership } from "@molis-ai/molis-work-contracts/modules/projects";
import type { WebRequestContext } from "./web-route-table.js";
import { htmlLang } from "./web-locale.js";
import { readText } from "@molis-ai/molis-work-host-base";
import { sendLocalWebRefusal } from "./web-http.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginNameWords } from "@molis-ai/molis-work-ui-host";
import { keptPluginDeclarations, pagePluginDirectory } from "./plugin-directory.js";
import { directoryWordResolver } from "./ui-text-provider.js";

/** GET display projection only. Availability, commands and content routes must use the strict Catalog methods. */
export function projectPluginMembershipForPage(catalog: MolisWorkProjectCatalog, projectId: string) {
  try { return catalog.projectPluginMembershipWithRevision(projectId); }
  catch (error) {
    if (!isHomePluginStoreRefusal(error)) throw error;
    return { ...catalog.storedProjectPluginMembership(projectId), unavailable: uiText.text("workbench.home-plugin-recovery.home-plugin-store-unavailable") };
  }
}

const BLOCK_TEXT = { projects: "workbench.owner-unavailable.block.projects", shelf: "workbench.owner-unavailable.block.shelf", home: "workbench.owner-unavailable.block.home" } as const;

/** The part's name for the card's title, in the person's words. */
function partTitle(owner: UnavailableOwner, project: { display_name: string } | null, home?: string): string {
  const { block } = owner;
  if (block.kind === "plugin") {
    try {
      const listed = pagePluginDirectory(home).find(entry => entry.plugin_id === block.plugin_id);
      if (listed?.name) return listed.name;
      // Not listed (uninstalled with its data kept, say): the name its installation's package still gives, as for every plugin.
      const kept = home ? keptPluginDeclarations(home)(block.plugin_id) : undefined;
      if (kept) return pluginNameWords(kept.manifest, directoryWordResolver(kept.text)).name;
    } catch { /* The Home plugin ledger may itself be unreadable: then no plugin's name can be read. */ }
    // Never its UUID: a plugin whose name cannot be read is called a plugin, whoever made it (129-6 ③, within the recorded design
    // 「对所有插件一样」).
    return uiText.text("workbench.owner-unavailable.block.plugin");
  }
  if (block.kind === "project") return project?.display_name ?? uiText.text("workbench.owner-unavailable.block.project");
  if (block.kind === "setting") return hostRecoveryPages.settingsSectionLabel(block.page) ?? block.page;
  return uiText.text(BLOCK_TEXT[block.kind]);
}

/** The card for a store an open refused, when it is one of this Home's; otherwise nothing, and the caller lets the error go on as it is. */
export function ownerUnavailableCard(owner: UnavailableOwner, project: { display_name: string } | null, reloadHref: string, home?: string): OwnerUnavailableCard {
  return { title: partTitle(owner, project, home), reason: owner.reason, diagnostic_id: owner.diagnostic_id, reload_href: reloadHref };
}

/**
 * Every store of this Home that an open refused gets the same card in place of the page; the Home plugin ledger's page
 * also keeps the saved plugins it can still list. A read API answers a ledger refusal without substitute data; a write is never caught here.
 * An error from anything that is not one of this Home's stores is not swallowed, whatever its code (RAC-403).
 */
export async function withOwnerUnavailablePage(context: WebRequestContext, projectId: string | null, render: () => Promise<unknown>) {
  try { await render(); }
  catch (error) {
    const { request, response, url, serverOptions, composition } = context, home = serverOptions.homeDirectory;
    if (!(error instanceof ActionError) || request.method !== "GET" || !home || response.headersSent) throw error;
    const refused: ActionError = error, ledger: boolean = isHomePluginStoreRefusal(refused), owner = refusedOwner(home, refused);
    if (!ledger && !owner) throw error;
    if (url.pathname.startsWith("/api/")) {
      // A read answers "unavailable" with the part and the number to quote, never substitute data; keep the store’s own words when it names them.
      sendLocalWebRefusal(response, ledger
        ? new ActionError(error.code, "Plugin store unavailable", { kind: "unavailable", cause: error, text_key: "workbench.home-plugin-recovery.home-plugin-store-unavailable" })
        : new ActionError(refused.code, "Owner store unavailable", { kind: "unavailable", cause: refused,
          text_key: refused.text_key ?? "common.error.unavailable", text_args: refused.text_args, recovery: refused.recovery,
          details: { ...(refused.details ?? {}), block: owner?.block.kind, diagnostic_id: owner?.diagnostic_id, reason: owner?.reason } }));
      return;
    }
    // The unavailable ledger may be the only record of which plugin serves this project URL.
    if (!projectId && url.pathname !== "/" && !/^\/(?:settings|capabilities|planning|assistant|side)(?:\/|$)/u.test(url.pathname)) throw error;
    const selectedId = projectId ?? url.searchParams.get("project");
    const prefix = projectId ? `/projects/${encodeURIComponent(projectId)}` : "", reloadHref = prefix + url.pathname + url.search;
    // The project's name and saved plugins come from the catalog; when the catalog is the store refused, there is nothing to read them from.
    const projection = selectedId && owner?.block.kind !== "projects" ? await composition.withCatalog({ homeDirectory: home }, catalog => ({
      project: catalog.getProject(selectedId), membership: ledger ? catalog.storedProjectPluginMembership(selectedId) : undefined,
    })) : { project: null, membership: ledger ? { plugins: [] } : undefined };
    const card: OwnerUnavailableCard = owner && !ledger ? ownerUnavailableCard(owner, projection.project, reloadHref, home)
      : { title: uiText.text("workbench.owner-unavailable.block.home-plugin-ledger"), reason: owner?.reason ?? "unreadable",
        diagnostic_id: owner?.diagnostic_id ?? diagnosticId("home-plugin-runtime"), reload_href: reloadHref };
    sendOwnerUnavailablePage(context, card, projection.project, projection.membership);
  }
}

/** The owner of a store of this Home that an open refused for its version or structure; nothing for any other error (RAC-403). */
export function refusedOwner(home: string | undefined, error: unknown): UnavailableOwner | undefined {
  const refusal = home ? storeRefusal(error) : undefined;
  return refusal ? describeUnavailable(refusal) : undefined;
}

/** The card page, in place of whatever the request would have drawn: 200, because the page itself is what the person asked for. */
export function sendOwnerUnavailablePage({ response, composition }: WebRequestContext, card: OwnerUnavailableCard,
  project: { project_id: string; display_name: string } | null, membership?: ProjectPluginMembership) {
  const html = hostRecoveryPages.ownerUnavailablePage({ project, card, ...(membership ? { membership } : {}) }, { readText, htmlLang, desktop: composition.desktopRenderer });
  response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store", "content-security-policy": composition.PAGE_CSP, "x-content-type-options": "nosniff", "referrer-policy": "same-origin" });
  response.end(html);
}
