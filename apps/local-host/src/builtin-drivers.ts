import { createRequire } from "node:module";
import { join } from "node:path";
import type {
  AccountDriver,
  CliDriver,
  DocumentDriver,
  IntegrationDriverDefinition,
  IntegrationDrivers,
  IntegrationHostPorts,
  LocalMcpServerDeclaration,
  MailboxDriver,
  MaterialSiteDriver,
  OAuthCallbackAlias,
  RepositoryDriver,
  WebSearchDriver,
} from "@molis-ai/molis-work-contracts/platform/integration-drivers";
import { BUILTIN_PLUGINS_DIRECTORY } from "./extension-host/launch.js";
import type { PublicFeedDriver } from "./public-feed-driver.js";

export type { CliApiBridge, CliDriver, RepositoryGit as ResearchGit } from "@molis-ai/molis-work-contracts/platform/integration-drivers";

function once<T>(make: () => T): () => T {
  let made: { value: T } | undefined;
  return () => {
    made ??= { value: make() };
    return made.value;
  };
}

/** A PowerShell module name goes into the commands the Host runs and the one a person copies, so only a plain name registers. */
const POWERSHELL_MODULE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u;
function checkedCli(drivers: Readonly<Record<string, CliDriver>>): Readonly<Record<string, CliDriver>> {
  for (const [service, driver] of Object.entries(drivers))
    if (driver.powershell_module !== undefined && !POWERSHELL_MODULE.test(driver.powershell_module)) throw new Error(`the CLI of ${service} declares a PowerShell module that is not a plain module name`);
  return drivers;
}

/**
 * What the integrations declare, merged by kind (D3 A, M11): a second declaration of the same service or of a single driver is a build
 * mistake and stops the Host as it starts.
 */
export function integrationDriverDirectory(declared: readonly IntegrationDrivers[]) {
  function merged<T>(pick: (drivers: IntegrationDrivers) => Readonly<Record<string, T>> | undefined, what: string): Readonly<Record<string, T>> {
    const result: Record<string, T> = {};
    for (const drivers of declared) for (const [service, value] of Object.entries(pick(drivers) ?? {})) {
      if (Object.hasOwn(result, service)) throw new Error(`two integrations declare the ${what} of ${service}`);
      result[service] = value;
    }
    return Object.freeze(result);
  }
  function single<T>(pick: (drivers: IntegrationDrivers) => T | undefined, what: string): () => T {
    const found = declared.map(pick).filter((value): value is T => value !== undefined);
    if (found.length > 1) throw new Error(`two integrations declare the ${what}`);
    return () => {
      if (!found.length) throw new Error(`no integration declares a ${what}`);
      return found[0]!;
    };
  }
  function callbackAliases(): readonly OAuthCallbackAlias[] {
    const aliases = declared.flatMap(drivers => drivers.oauth_callback_aliases ?? []), paths = new Set<string>();
    for (const alias of aliases) {
      if (paths.has(alias.path)) throw new Error(`two integrations declare the OAuth return address ${alias.path}`);
      paths.add(alias.path);
    }
    return Object.freeze(aliases);
  }
  const declarationPorts: IntegrationHostPorts = {
    provider: () => () => { throw new Error("integration provider is not bound while reading declarations"); },
  };
  function collectDocuments(): {
    readonly bySource: Readonly<Record<string, DocumentDriver>>;
    readonly fallback: DocumentDriver | undefined;
    readonly single: () => DocumentDriver;
  } {
    const bySource: Record<string, DocumentDriver> = {};
    let fallback: DocumentDriver | undefined;
    const all: DocumentDriver[] = [];
    for (const drivers of declared) {
      if (!drivers.documents) continue;
      const sources = (drivers.integrations?.(declarationPorts) ?? [])
        .flatMap(definition => (definition.manifest.integrations ?? [])
          .flatMap(integration => integration.kind === "document_import" && integration.document_source ? [integration.document_source] : []));
      if (sources.length) {
        for (const source of sources) {
          if (Object.hasOwn(bySource, source)) throw new Error(`two integrations declare the document driver of ${source}`);
          bySource[source] = drivers.documents;
        }
      } else {
        if (fallback) throw new Error("two integrations declare the document driver");
        fallback = drivers.documents;
      }
      all.push(drivers.documents);
    }
    return {
      bySource: Object.freeze(bySource),
      fallback,
      single: () => {
        if (!all.length) throw new Error("no integration declares a document driver");
        if (all.length > 1) throw new Error("two integrations declare the document driver");
        return all[0]!;
      },
    };
  }
  const accounts = merged<AccountDriver>(drivers => drivers.accounts, "account"), webSearch = merged<WebSearchDriver>(drivers => drivers.web_search, "web search");
  const marks = merged<string>(drivers => drivers.marks, "mark"), oauthCallbackAliases = callbackAliases();
  const localMcpServers = merged<LocalMcpServerDeclaration>(drivers => drivers.local_mcp_servers, "local MCP server");
  const cli = checkedCli(merged<CliDriver>(drivers => drivers.cli, "CLI")), publicFeed = single(drivers => drivers.public_feed, "public-feed driver");
  const documents = collectDocuments();
  const materialSites = Object.values(merged<MaterialSiteDriver>(drivers => drivers.material_sites, "material site reader"));
  const mailboxes = (() => {
    const byService: Record<string, MailboxDriver> = {};
    const ordered: MailboxDriver[] = [];
    for (const drivers of declared) {
      if (!drivers.mailbox) continue;
      if (Object.hasOwn(byService, drivers.mailbox.service)) {
        throw new Error(`two integrations declare the mailbox driver of ${drivers.mailbox.service}`);
      }
      byService[drivers.mailbox.service] = drivers.mailbox;
      ordered.push(drivers.mailbox);
    }
    return {
      list: Object.freeze(ordered) as readonly MailboxDriver[],
      byService: Object.freeze(byService) as Readonly<Record<string, MailboxDriver>>,
    };
  })();
  return {
    /** The integrations, in the order their packages declare them: the order services are listed in. */
    integrations: (ports: IntegrationHostPorts): IntegrationDriverDefinition[] =>
      declared.flatMap(drivers => drivers.integrations?.(ports) ?? []),
    /** How an account is read, by service. */
    accounts,
    documents: documents.single,
    materialSiteFor: (url: URL) => materialSites.find(driver => driver.matches(url)),
    /** How an external document is read, by declared `document_source`. */
    documentDriver: (source: string): DocumentDriver | undefined => Object.hasOwn(documents.bySource, source) ? documents.bySource[source] : documents.fallback,
    documentsBySource: documents.bySource,
    webSearch,
    /** The services' brand marks. */
    marks,
    /** The official CLI drivers, by service: the Host runs only their fixed commands. */
    cli: () => cli,
    /** The public-feed driver: the platform's source pull asks it, never a package. Its transport and routes are the search layer's types. */
    publicFeed: once((): PublicFeedDriver => publicFeed()() as PublicFeedDriver),
    /** The OAuth return addresses the integrations' services were registered under; every one leads to the same callback handler. */
    oauthCallbackAliases: () => oauthCallbackAliases,
    /** The MCP servers the integrations declare run on this machine (started over stdio, or a desktop app's loopback address). */
    localMcpServers: () => localMcpServers,
    /** The repository driver: reads one source of a published research library at a pinned revision (`services.sourcePull.repository`). */
    repository: single<RepositoryDriver>(drivers => drivers.repository, "repository driver"),
    /** The mailbox drivers onboarding reads recent mail through, in declared order. */
    mailboxes: (): readonly MailboxDriver[] => mailboxes.list,
    /** One mailbox driver by service id, if an integration declares it. */
    mailboxDriver: (service: string): MailboxDriver | undefined => Object.hasOwn(mailboxes.byService, service) ? mailboxes.byService[service] : undefined,
    /** The default mailbox driver onboarding reads recent mail through. */
    mailbox: (): MailboxDriver => {
      if (!mailboxes.list.length) throw new Error("no integration declares a mailbox driver");
      return mailboxes.list[0]!;
    },
  };
}

const requireFromHere = createRequire(import.meta.url);

/**
 * Dynamically loads auxiliary host-side driver bundles emitted by `scripts/build-builtin-plugins.mjs` into
 * `dist/builtin-plugins/integrations/host-drivers.cjs` (Wave B2: zero compile-time driver hook in `plugin-registry.generated.ts`,
 * zero integration package imports anywhere in `apps/local-host/src/`).
 */
const loadDirectory = once(() => {
  const bundlePath = join(BUILTIN_PLUGINS_DIRECTORY, "integrations", "host-drivers.cjs");
  const loaded = requireFromHere(bundlePath) as { readonly drivers?: readonly IntegrationDrivers[] };
  return integrationDriverDirectory(loaded.drivers ?? []);
});

export const materialSiteFor = (url: URL): MaterialSiteDriver | undefined => loadDirectory().materialSiteFor(url);
export const builtinDocumentDriverFor = (source: string): DocumentDriver | undefined => loadDirectory().documentDriver(source);
export const builtinCliDrivers = (): Readonly<Record<string, CliDriver>> => loadDirectory().cli();
export const builtinPublicFeedDriver = (): PublicFeedDriver => loadDirectory().publicFeed();
export const builtinOAuthCallbackAliases = (): readonly OAuthCallbackAlias[] => loadDirectory().oauthCallbackAliases();
export const builtinLocalMcpServers = (): Readonly<Record<string, LocalMcpServerDeclaration>> => loadDirectory().localMcpServers();
export const builtinRepositoryReader = (): RepositoryDriver["read"] => loadDirectory().repository().read;
export const builtinMailboxDrivers = (): readonly MailboxDriver[] => loadDirectory().mailboxes();
export const mailboxDriver = (service: string): MailboxDriver | undefined => loadDirectory().mailboxDriver(service);

/** Lazily resolved read-only brand marks map (`Record<string, string>`), loaded on first property access. */
export const builtinConnectorMarks: Readonly<Record<string, string>> = new Proxy<Record<string, string>>({}, {
  get(_target, property) {
    const marks = loadDirectory().marks;
    return typeof property === "string" && Object.hasOwn(marks, property) ? marks[property] : undefined;
  },
  has(_target, property) {
    return typeof property === "string" && Object.hasOwn(loadDirectory().marks, property);
  },
  ownKeys() {
    return Reflect.ownKeys(loadDirectory().marks);
  },
  getOwnPropertyDescriptor(_target, property) {
    const marks = loadDirectory().marks;
    if (typeof property !== "string" || !Object.hasOwn(marks, property)) return undefined;
    return { enumerable: true, configurable: true, writable: false, value: marks[property] };
  },
});

const own = <T>(table: Readonly<Record<string, T>>, service: string): T | undefined => Object.hasOwn(table, service) ? table[service] : undefined;
/** How a service's account is read, if an integration declares it. */
export const accountDriver = (service: string): AccountDriver | undefined => own(loadDirectory().accounts, service);
/** The web search of a service, if an integration declares it. */
export const webSearchDriver = (service: string): WebSearchDriver | undefined => own(loadDirectory().webSearch, service);
/** Test-override factory: builds shipped integration definitions with a caller-supplied provider override (preserving `presentAccount` & `presentSource`). */
export const builtinIntegrationDrivers = (ports: IntegrationHostPorts): IntegrationDriverDefinition[] => loadDirectory().integrations(ports);
