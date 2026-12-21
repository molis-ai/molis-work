import type { WebProjectNavigation, WebInstallationDiagnostics } from "@molis-ai/molis-work-app-workbench";
import type { RuntimeIntegrationService } from "./installer/runtime-integration.js";
import type { MolisWorkWebServiceManager } from "./installer/web-service.js";
import type { MolisWorkLocalHost } from "./project-host.js";

export interface WebServerOptions {
  onTeamRevoked?: () => void;
  cloudImLease?: import("./personal-auth.js").PersonalAccountLease;
  /** Current entitlement for a team replica, bound by the installation surface. */
  teamReadOnly?: () => boolean;
  /** Realtime rooms for this exact live tenant surface. */
  teamRealtime?: import("./plugin-realtime.js").PluginRealtimeRooms;
  /** Installation-owned transport sessions, shared with the selected business core. */
  webSessions?: import("@molis-ai/molis-work-host-base").WebSessions;
  /** Trusted Host-only account configuration/credential ports. Never populated from an HTTP request. */
  account?: import("./account-host.js").AccountHostOptions;
  /** Installation-owned presentation: keep business inert until its account page joins the refresh barrier. */
  accountRegistration?: boolean;
  /** Trusted embedding/test port. Production uses the shared system directory chooser. */
  chooseDirectory?: import("./plugin-directory-service.js").DirectorySelection;
  /**
   * In-process fixture input. The public Web command always starts from the
   * Molis Work project catalog and never accepts a database path.
   */
  databasePath?: string;
  projectId?: string;
  /** Shared Web resource Home. Explicit value overrides MOLIS_WORK_HOME, then ~/.molis-work. */
  homeDirectory?: string;
  demo?: boolean;
  /**
   * Read-only root for Evidence locators that name a project-relative file.
   * The server never exposes an arbitrary local path.
   */
  projectRoot?: string;
  /** Shared in-process Runtime integration service. Tests may inject a fixture. */
  runtimeIntegrationService?: RuntimeIntegrationService;
  /** Trusted installation owner of MCP registrations; account Home proofs still bind the actual target Home. */
  mcpCredentialHomeDirectory?: string;
  /** Shared service manager so Web previews and confirmations use one in-memory plan. */
  webServiceManager?: MolisWorkWebServiceManager;
  /** Bound by the installation composition; business Homes never infer the installation's location. */
  installationDiagnostics?: (projectCount: number) => WebInstallationDiagnostics;
  /** The installation fixes this core to its original account lease; standalone embeddings omit it. */
  assertAccountCurrent?: () => void;
  /** The installation recognizes a server-issued native WebView session, not a caller flag. */
  isNativeAccountRequest?: (request: import("node:http").IncomingMessage) => boolean;
  /** Test-only deterministic local Web control token. Production persists one per Molis Work home. */
  controlToken?: string;
  /** Shared Local Host fixture or embedding owner. Production Web owns one when omitted. */
  localHost?: MolisWorkLocalHost;
  /** How often (milliseconds, default one minute) the server finishes project deletions that other processes left pending. */
  deletionSweepMs?: number;
  /**
   * The listener that hands this Home's web core its requests. A core does not listen itself (`SpaceWebSurface`): what it says about its own
   * address (the discussion page's host check, the plugin terminal's page address, the studio preview) is this listener's. `close` is given
   * by a listener of the core's own (`singleHomeWebServer`): it runs once the core's streams have stopped and before anything else closes,
   * so the requests under way on it finish first, whoever closes first, the core or its Host.
   */
  listener?: { address(): ReturnType<import("node:http").Server["address"]>; close?(): Promise<void> };
}

/** What a Home's web core lends what it attaches: the upgrades it is handed, in the order attached, and the signal that it has closed. */
export interface WebCoreAttachments {
  onUpgrade(handler: (request: import("node:http").IncomingMessage, socket: import("node:stream").Duplex, head: Buffer) => void): void;
  readonly closed: AbortSignal;
}

export interface ResolvedWebBoardOptions {
  databasePath: string;
  projectId: string;
  demo?: boolean;
  projectRoot?: string;
  project: WebProjectNavigation | null;
  projects: WebProjectNavigation[];
  routePrefix: string;
  homeDirectory?: string;
}

export type ResolvedWebRequest =
  | { kind: "catalog_index"; projects: WebProjectNavigation[]; /** The person's projects, the personal space not counted (first run, counts). */ projectCount: number }
  /** `gone`: the catalog said it holds no such project (BL-attention-404-by-code); without it the address names no project at all. */
  | { kind: "project_not_found"; gone?: true }
  /** The address is neither the catalog's nor a project's: there is no such page. */
  | { kind: "page_not_found" }
  | { kind: "board"; pathname: string; options: ResolvedWebBoardOptions };
