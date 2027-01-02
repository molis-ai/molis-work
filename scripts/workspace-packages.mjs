import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { isMainScript } from "./script-paths.mjs";
import { checkDevRequirements } from "./package-dev-requirements.mjs";
import { checkPackageOwners, packageOwner } from "./package-owners.mjs";

const REGISTRY_ERRORS = [];
/** The only words a package that exists may carry (docs/SSOT-MATRIX.md §2); `absent` is for rows of packages not created yet. */
export const PACKAGE_MATURITY = ["production", "experimental", "slice"];
/** The error for a maturity word a package may not carry (W5-15 vocabulary), or undefined when the word is allowed. */
export function maturityWordError(packagePath, maturity) {
  if (PACKAGE_MATURITY.includes(maturity)) return undefined;
  return `${packagePath}: package maturity must be one of ${PACKAGE_MATURITY.join("/")}, got ${JSON.stringify(maturity)}`;
}
function assertMaturity(packagePath, maturity) {
  const error = maturityWordError(packagePath, maturity);
  if (error) REGISTRY_ERRORS.push(error);
  return maturity;
}

const PLUGIN_ROOTS = ["plugins/native", "plugins/official-integrations"];
const PLUGIN_CONTRACT = "@molis-ai/molis-work-contracts/platform/plugin";
/** The keys a built-in plugin may declare in its own "molis-work" block (W5-15); the registry derives path, name, kind and contract. */
const PLUGIN_BLOCK_KEYS = ["maturity", "capabilities", "registration", "extraWorkspaceDependencies", "extraDependencies"];

const REPOSITORY_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

/** The layer a package belongs to, decided by its path; the boundary rules and CODEOWNERS roles read it. */
function kindOfPath(packagePath) {
  if (packagePath.startsWith("apps/")) return "app";
  if (packagePath.startsWith("packages/")) return "foundation";
  if (packagePath.startsWith("modules/")) return "module";
  if (packagePath.startsWith("horizontal/")) return "horizontal";
  if (PLUGIN_ROOTS.some(parent => packagePath.startsWith(`${parent}/`))) return "plugin";
  if (packagePath.startsWith("tooling/")) return "tooling";
  throw new Error(`${packagePath}: no package layer for this path`);
}

function packageManifest(packagePath) {
  return readJson(path.join(REPOSITORY_ROOT, packagePath, "package.json"));
}

const entry = (packagePath, contract, status = {}) => {
  const kind = kindOfPath(packagePath);
  return {
    path: packagePath,
    name: packageManifest(packagePath).name,
    kind,
    contract,
    // Role and review accounts, from the rules in package-owners.mjs; they render the SSOT 归属 column and .github/CODEOWNERS.
    owner: packageOwner(packagePath, kind),
    maturity: assertMaturity(packagePath, status.maturity),
    capabilities: status.capabilities ?? [],
    extraWorkspaceDependencies: status.extraWorkspaceDependencies ?? [],
    extraDependencies: status.extraDependencies ?? {},
    extraOptionalDependencies: status.extraOptionalDependencies ?? {},
  };
};

/**
 * The built-in plugins, each read from its own package.json "molis-work" block (W5-02 PR-C, PG-069): a new plugin writes its entry
 * in its own package, and nothing here names it. In directory order, which is code-point order. The block may only carry the keys
 * in PLUGIN_BLOCK_KEYS (W5-15): the layer comes from the path, and the contract from PLUGIN_CONTRACT.
 */
export function pluginPackageEntries(root) {
  return PLUGIN_ROOTS.flatMap(parent => entriesUnder(root, parent));
}

function entriesUnder(root, parent) {
  const directory = path.join(root, parent);
  if (!fs.existsSync(directory)) return [];
  return fs.readdirSync(directory).sort().flatMap((name) => {
    const packagePath = `${parent}/${name}`;
    const file = path.join(root, packagePath, "package.json");
    if (!fs.existsSync(file)) return [];
    const manifest = readJson(file), block = manifest["molis-work"];
    if (block === undefined) {
      REGISTRY_ERRORS.push(`${packagePath}: missing molis-work block; a built-in plugin declares maturity, capabilities and registration there`);
    }
    const declared = Object.keys(block ?? {}).filter((key) => !PLUGIN_BLOCK_KEYS.includes(key));
    if (declared.length > 0) {
      REGISTRY_ERRORS.push(`${packagePath}: molis-work block may only declare ${PLUGIN_BLOCK_KEYS.join("/")}; it declares ${declared.join("/")}`);
    }
    if (block?.registration !== "./registration") {
      REGISTRY_ERRORS.push(`${packagePath}: molis-work.registration must be "./registration"`);
    }
    const kind = kindOfPath(packagePath);
    return [{
      path: packagePath,
      name: manifest.name,
      kind,
      contract: PLUGIN_CONTRACT,
      owner: packageOwner(packagePath, kind),
      maturity: assertMaturity(packagePath, block?.maturity),
      capabilities: block?.capabilities ?? [],
      extraWorkspaceDependencies: block?.extraWorkspaceDependencies ?? [],
      extraDependencies: block?.extraDependencies ?? {},
      registration: block?.registration,
    }];
  });
}

export const WORKSPACE_PACKAGES = [
  entry("modules/sync-replication", "@molis-ai/molis-work-contracts/modules/sync-replication", {
    maturity: "slice",
    capabilities: [
      "sync.replication.v1",
      "sync.conflicts.v1",
      "sync.history.v1",
      "sync.status.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-runtime", "@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage", "@molis-ai/molis-work-sync-journal"]
  }),
  entry("modules/local-collab", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    capabilities: [
      "local-collab.discussion.v1",
      "local-collab.continuity.v1",
      "local-collab.identity.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-plugin-sdk"
    ]
  }),
  entry("apps/desktop", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    capabilities: [
      "desktop.shell.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-service-runtime-host",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-app-local-host",
      "@molis-ai/molis-work-module-local-collab"
    ]
  }),
  entry("apps/workbench", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    capabilities: [
      "workbench.shell.v1",
      "workbench.ui-slots.v1",
      "workbench.work-composition.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-module-artifacts",
      "@molis-ai/molis-work-ui-host",
      "@molis-ai/molis-work-design-system",
      "@molis-ai/molis-work-plugin-sdk",
      // The platform's plugin studio (47-1 C): the shell frames its declared surface.
      "@molis-ai/molis-work-plugin-studio",
      // Shelf, a platform part (44B): the shell frames its declared surface the same way.
      "@molis-ai/molis-work-module-shelf"
    ],
    extraDependencies: {
      "@xterm/xterm": "^6.0.0",
      "@xterm/addon-fit": "^0.11.0"
    }
  }),
  entry("apps/local-host", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    capabilities: [
      "local-host.client.v1",
      "local-host.single-writer.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-service-browser",
      "@molis-ai/molis-work-service-computer",
      "@molis-ai/molis-work-service-connectors",
      "@molis-ai/molis-work-service-installer",
      "@molis-ai/molis-work-service-materials",
      "@molis-ai/molis-work-service-models",
      "@molis-ai/molis-work-service-voice",
      "@molis-ai/molis-work-module-sync-replication",
      "@molis-ai/molis-work-service-prompts",
      "@molis-ai/molis-work-service-code-intelligence",
      "@molis-ai/molis-work-sync-journal",
      "@molis-ai/molis-work-module-local-collab",
      // The platform's plugin studio (47-1 C): its workflow, drafts and the surface the Host serves.
      "@molis-ai/molis-work-plugin-studio",
      "@molis-ai/molis-work-app-mcp",
      "@molis-ai/molis-work-app-workbench",
      "@molis-ai/molis-work-design-system",
      "@molis-ai/molis-work-kernel",
      "@molis-ai/molis-work-module-acceptance",
      "@molis-ai/molis-work-module-artifacts",
      "@molis-ai/molis-work-module-characters",
      "@molis-ai/molis-work-module-context-ledger",
      "@molis-ai/molis-work-module-judgment-rules",
      "@molis-ai/molis-work-module-projects",
      "@molis-ai/molis-work-module-shelf",
      "@molis-ai/molis-work-plugin-runtime",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-account",
      "@molis-ai/molis-work-service-agent-host",
      "@molis-ai/molis-work-service-appearance",
      "@molis-ai/molis-work-service-assistant",
      "@molis-ai/molis-work-service-attention",
      "@molis-ai/molis-work-service-blueprints",
      "@molis-ai/molis-work-service-runtime-host",
      "@molis-ai/molis-work-service-scheduler",
      "@molis-ai/molis-work-service-notifications",
      "@molis-ai/molis-work-service-placement",
      "@molis-ai/molis-work-service-search",
      "@molis-ai/molis-work-service-observation",
      "@molis-ai/molis-work-service-permissions",
      "@molis-ai/molis-work-service-evaluation",
      "@molis-ai/molis-work-service-knowledge",
      "@molis-ai/molis-work-service-mainline",
      "@molis-ai/molis-work-service-memory",
      "@molis-ai/molis-work-service-sessions",
      "@molis-ai/molis-work-service-surfaces",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-ui-host"
    ],
    extraOptionalDependencies: { "node-pty": "1.1.0" },
    extraDependencies: {
      esbuild: "^0.28.2",
      ws: "^8.23.1",
      "@adeptify/search-evidence-layer": "file:../../vendor/search-evidence-layer/adeptify-search-evidence-layer-0.4.1.tgz"
    }
  }),
  entry("apps/mcp", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    capabilities: [
      "mcp.protocol.v1",
      "mcp.action-tools.v1",
      "mcp.runtime-context.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk"
    ]
  }),
  entry("packages/contracts", "@molis-ai/molis-work-contracts", {
    maturity: "production"
  }),
  entry("packages/kernel", "@molis-ai/molis-work-contracts/platform/kernel", {
    maturity: "production",
    capabilities: [
      "kernel.capability-registry.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk"
    ],
    extraDependencies: {
      ajv: "^8.20.0",
      "ajv-formats": "^3.0.1"
    }
  }),
  entry("packages/plugin-runtime", "@molis-ai/molis-work-contracts/platform/plugin", {
    maturity: "production",
    capabilities: [
      "plugin.lifecycle.v1",
      "plugin.grants.v1",
      "plugin.recovery.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-kernel",
      "@molis-ai/molis-work-plugin-sdk"
    ]
  }),
  entry("packages/plugin-sdk", "@molis-ai/molis-work-contracts/platform/plugin", {
    maturity: "production",
    capabilities: [
      "plugin.define.v1",
      "integration.polling.v1"
    ]
  }),
  entry("packages/storage", "@molis-ai/molis-work-contracts/platform/storage", {
    maturity: "production",
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk"]
  }),
  // 110-2: the local change journal and person-config replica, below the platform services that sync their own config.
  entry("packages/sync-journal", "@molis-ai/molis-work-contracts/platform/sync-transport", {
    maturity: "production",
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage"]
  }),
  // 62-4B-2e: what every part of the local Host shares below its services (logging, Host errors, outbound requests,
  // socket authority, the request's language and error wording); the Host registers the workbench's words at start.
  entry("packages/host-base", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-kernel",
      "@molis-ai/molis-work-plugin-runtime",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-ui-host"
    ]
  }),
  entry("packages/ui-host", "@molis-ai/molis-work-contracts/platform/ui", {
    maturity: "slice",
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk"],
    capabilities: [
      "ui.contribution.registry.v1",
      "ui.surface.render.v1",
      "ui.slot.mount.v1"
    ]
  }),
  entry("packages/design-system", "@molis-ai/molis-work-contracts/platform/ui", {
    maturity: "production",
    capabilities: [
      "design-system.theme.v1",
      "design-system.tokens.v1",
      "design-system.accessibility.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk"
    ],
    extraDependencies: {
      lucide: "^1.31.0"
    }
  }),
  entry("packages/test-kit", "@molis-ai/molis-work-contracts/platform/testing", {
    maturity: "slice",
    extraWorkspaceDependencies: ["@molis-ai/molis-work-kernel", "@molis-ai/molis-work-storage"],
    capabilities: [
      "workspace-boundary-policy",
      "headless-chrome-driver",
      "local-host-http-client"
    ]
  }),
  entry("modules/projects", "@molis-ai/molis-work-contracts/modules/projects", {
    maturity: "production",
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-sync-journal"
    ],
    capabilities: [
      "project-identity",
      "project-catalog",
      "workspace-membership",
      "project-deletion-receipts",
      "projects.actions.v1",
      "projects.guidance.v1",
      "projects.recycle.v1",
      "runtime-context-bindings"
    ]
  }),
  entry("modules/context-ledger", "@molis-ai/molis-work-contracts/modules/context-ledger", {
    maturity: "slice",
    capabilities: [
      "context.edges.v1"
    ]
  }),
  entry("modules/acceptance", "@molis-ai/molis-work-contracts/modules/acceptance", {
    maturity: "slice",
    capabilities: [
      "acceptance.requirements.v1",
      "acceptance.deliveries.v1",
      "acceptance.reports.v1",
      "acceptance.evidence.v1",
      "acceptance.decisions.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-sync-journal"
    ]
  }),
  entry("modules/artifacts", "@molis-ai/molis-work-contracts/modules/artifacts", {
    maturity: "production",
    capabilities: [
      "artifacts.identity.v1",
      "artifacts.version-repository.v1",
      "artifacts.opaque-content.v1",
      "artifacts.compatibility.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk"
    ]
  }),
  entry("modules/shelf", "@molis-ai/molis-work-contracts/platform/plugin", {
    maturity: "slice",
    capabilities: [
      "shelf.store.v1",
      "shelf.jobs.v1",
      "shelf.ui-contribution.v1",
      "shelf.http-routes.v1",
      "shelf.actions.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk"
    ]
  }),
  entry("modules/characters", "@molis-ai/molis-work-contracts/modules/characters", {
    maturity: "slice",
    capabilities: [
      "characters.query.v1",
      "characters.command.v1",
      "characters.actions.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-sync-journal"
    ]
  }),
  entry("modules/judgment-rules", "@molis-ai/molis-work-contracts/modules/functions", {
    maturity: "production",
    capabilities: [
      "functions.query.v1",
      "functions.command.v1",
      "functions.evaluate"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-sync-journal"
    ]
  }),
  entry("horizontal/account", "@molis-ai/molis-work-contracts/services/account", {
    maturity: "slice",
    capabilities: [
      "account.central-client.v1",
      "account.profile.v1",
      "account.tenants.v1",
      "account.members.v1",
      "account.invitations.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk"]
  }),
  entry("horizontal/agent-host", "@molis-ai/molis-work-contracts/services/agent-host", {
    maturity: "production",
    capabilities: [
      "agent.host.v1",
      "agent.review-queue.v1",
      "agent.runtimes",
      "agent.run.start",
      "agent.sessions.v1",
      "agent.conversations.v1",
      "agent.subagents.v1",
      "agent.collaboration.v1",
      "agent.work-lifetimes.v1",
      "agent.mcp.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-code-intelligence",
      "@molis-ai/molis-work-service-prompts",
      "@molis-ai/molis-work-storage"
    ],
    extraDependencies: {
      "@prologue/sdk": "file:../../vendor/prologue-sdk/prologue-sdk-0.1.0-rc.4.tgz"
    }
  }),
  // 62-4B-2f: the person's connections to outside services (accounts, sign-in, requests, MCP servers); the registry of running plugins and
  // what else the connections need of the Host is one port, handed over in apps/local-host/src/connector-host.ts.
  entry("horizontal/connectors", "@molis-ai/molis-work-contracts/services/connector-host", {
    maturity: "production",
    capabilities: [
      "connectors.connections.v1",
      "connectors.oauth.v1",
      "connectors.mcp.v1",
      "connectors.web-search.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-kernel",
      "@molis-ai/molis-work-plugin-runtime",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-agent-host",
      "@molis-ai/molis-work-service-materials",
      "@molis-ai/molis-work-service-observation",
      "@molis-ai/molis-work-service-permissions",
      "@molis-ai/molis-work-service-runtime-host",
      "@molis-ai/molis-work-service-search",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-ui-host"
    ],
    extraDependencies: {
      "@modelcontextprotocol/sdk": "^1.32.2",
      // Implicitly resolved via createRequire in stdio-mcp-launch.ts for the Feishu/Lark catalog MCP connector (mcp-methods.ts).
      "@larksuiteoapi/lark-mcp": "0.5.1"
    }
  }),
  // The models the person set up; what they need of the Host is one port, handed over in apps/local-host/src/model-host.ts.
  entry("horizontal/models", "@molis-ai/molis-work-contracts/services/models", {
    maturity: "production",
    capabilities: [
      "models.providers.v1",
      "models.preferences.v1",
      "models.status.v1",
      "models.inference.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-kernel",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-agent-host",
      "@molis-ai/molis-work-service-connectors",
      "@molis-ai/molis-work-service-prompts",
      "@molis-ai/molis-work-storage"
    ]
  }),
  // 62-4B-2e: installing and refreshing a Home's program, connecting coding tools, the web entry's background service, uninstalling and the
  // distribution packages; what they need of the Host is one port, handed over in apps/local-host/src/host-installer.ts.
  entry("horizontal/installer", "@molis-ai/molis-work-contracts/platform/app-host", {
    maturity: "production",
    capabilities: [
      "installer.home-lifecycle.v1",
      "installer.runtime-integration.v1",
      "installer.web-service.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-account",
      "@molis-ai/molis-work-service-memory",
      "@molis-ai/molis-work-service-runtime-host",
      "@molis-ai/molis-work-storage"
    ]
  }),
  // 62-4B-2e: reading materials (files, pages, conversation attachments, original files, origins); the materials pane's actions, what the
  // Host's own entry vouches for and the installed site readers stay with the Host, the native helper in apps/local-host/native/materials.
  entry("horizontal/materials", "@molis-ai/molis-work-contracts/services/materials", {
    maturity: "production",
    capabilities: [
      "materials.read.v1",
      "materials.extraction.v1",
      "materials.origins.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-runtime",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ],
    // The document parsers, each run in a worker of this package.
    extraDependencies: {
      "pdfjs-dist": "6.3.289",
      fflate: "0.8.3",
      mammoth: "1.12.3",
      officeparser: "8.1.1"
    }
  }),
  // 62-4B-2e: computer use (the desk, its driver and rounds, records, application tiers and the checks around an action); its HTTP routes,
  // socket, assembly, settings grants, record file source and the model-backed risk assessor stay with the Host, the native helper in
  // apps/local-host/native/computer.
  entry("horizontal/computer", "@molis-ai/molis-work-contracts/services/computer", {
    maturity: "production",
    capabilities: [
      "computer.desk.v1",
      "computer.records.v1",
      "computer.settings.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  // 120-2: voice input (one dictation, what turns it into text, the recording it holds in memory); its socket, assembly, settings and the
  // person's chosen service stay with the Host, the native helper in apps/local-host/native/voice.
  entry("horizontal/voice", "@molis-ai/molis-work-contracts/services/voice", {
    maturity: "production",
    capabilities: [
      "voice.input.v1",
      "voice.status.v1",
      "voice.settings.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-host-base"]
  }),
  // 62-4B-2e: the browser the Host drives (Chrome over the DevTools protocol, its pages and search engines, reading and operating a page);
  // its HTTP routes, socket and the person's site decisions stay with the Host.
  entry("horizontal/browser", "@molis-ai/molis-work-contracts/services/browser", {
    maturity: "production",
    capabilities: [
      "browser.host.v1",
      "browser.surface-driver.v1",
      "browser.settings.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-runtime-host",
      "@molis-ai/molis-work-storage"
    ]
  }),
  // Language servers for one folder. The Agent Host gives a round its lookups and write checks; the Host reads a file's symbols for the `@` picker.
  entry("horizontal/code-intelligence", "@molis-ai/molis-work-contracts/services/agent-host", {
    maturity: "production",
    capabilities: [
      "code-intelligence.lsp.v1",
      "code-intelligence.symbols.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-host-base", "@molis-ai/molis-work-plugin-sdk"]
  }),
  entry("horizontal/runtime-host", "@molis-ai/molis-work-contracts/services/runtime-host", {
    maturity: "slice",
    capabilities: [
      "runtime.host.v1",
      "runtime.terminal-pty.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-host-base"],
    extraOptionalDependencies: { "node-pty": "1.1.0" }
  }),
  entry("horizontal/scheduler", "@molis-ai/molis-work-contracts/services/scheduler", {
    maturity: "production",
    capabilities: [
      "scheduler.wakeup.v1",
      "scheduler.due-registry.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  // What waits on the person, read from each owner; which plugins are owners now, the services plugins call and the pages stay with the Host.
  entry("horizontal/attention", "@molis-ai/molis-work-contracts/modules/attention-resumption", {
    maturity: "production",
    capabilities: [
      "attention.reader.v1",
      "attention.handling.v1",
      "attention.sync.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-sync-journal"
    ]
  }),
  // 117-2: the Assistant's conversations, rounds, hand-outs and records. What it needs of the Host is handed over in
  // apps/local-host/src/assistant, where its page routes, what the Host vouches for and what is told of its works stay.
  entry("horizontal/assistant", "@molis-ai/molis-work-contracts/services/assistant", {
    maturity: "production",
    capabilities: [
      "assistant.conversations.v1",
      "assistant.delegation.v1",
      "assistant.work-line.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-kernel",
      "@molis-ai/molis-work-plugin-runtime",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-agent-host",
      "@molis-ai/molis-work-service-attention",
      "@molis-ai/molis-work-service-connectors",
      "@molis-ai/molis-work-service-materials",
      "@molis-ai/molis-work-service-memory",
      "@molis-ai/molis-work-service-notifications",
      "@molis-ai/molis-work-service-permissions",
      "@molis-ai/molis-work-service-prompts",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-sync-journal"
    ],
    // Reads what the person's own terminal shows.
    extraDependencies: { "@xterm/xterm": "^6.0.0" }
  }),
  // 125-3a: what the person is told, whoever says it; who says what and when, and the pages, stay with the Host and the workbench.
  entry("horizontal/notifications", "@molis-ai/molis-work-contracts/services/notifications", {
    maturity: "slice",
    capabilities: [
      "notifications.delivery.v1",
      "notifications.quiet.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  entry("horizontal/observation", "@molis-ai/molis-work-contracts/services/observation", {
    maturity: "slice",
    capabilities: [
      "observation.report.v1",
      "observation.records.v1",
      "observation.evidence.v1",
      "observation.coverage.v1",
      "observation.cleanup.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  entry("horizontal/blueprints", "@molis-ai/molis-work-contracts/services/blueprints", {
    maturity: "slice",
    capabilities: [
      "blueprints.setups.v1",
      "blueprints.adoption.v1",
      "blueprints.arrangement.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage", "@molis-ai/molis-work-sync-journal"],
  }),
  entry("horizontal/permissions", "@molis-ai/molis-work-contracts/services/project-approvals", {
    maturity: "slice",
    capabilities: [
      "permissions.service.v1",
      "permissions.project-approvals.v1",
      "permissions.plugin-context.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage", "@molis-ai/molis-work-sync-journal"],
  }),
  entry("horizontal/prompts", "@molis-ai/molis-work-contracts/services/prompts", {
    maturity: "production",
    capabilities: [
      "prompts.catalog.v1",
      "prompts.overrides.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage", "@molis-ai/molis-work-sync-journal"],
  }),
  entry("horizontal/evaluation", "@molis-ai/molis-work-contracts/services/evaluation", {
    maturity: "slice",
    capabilities: [
      "evaluation.samples.v1",
      "evaluation.runs.v1",
      "evaluation.reviews.v1",
      "evaluation.metrics.v1",
      "evaluation.rounds.v1",
      "evaluation.experiments.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  entry("horizontal/memory", "@molis-ai/molis-work-contracts/services/memory", {
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage"],
    maturity: "production",
    capabilities: [
      "memory.recall.v1",
      "memory.manage.v1"
    ]
  }),
  entry("horizontal/knowledge", "@molis-ai/molis-work-contracts/services/knowledge", {
    maturity: "production",
    capabilities: [
      "knowledge.recall.v1",
      "knowledge.cards.v1",
      "knowledge.organize.v1",
      "knowledge.receipts.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  entry("horizontal/search", "@molis-ai/molis-work-contracts/services/search", {
    maturity: "production",
    capabilities: [
      "search.query.v1",
      "search.index.v1"
    ],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage"]
  }),
  entry("horizontal/appearance", "@molis-ai/molis-work-contracts/platform/ui", {
    maturity: "slice",
    capabilities: ["appearance.selection.get.v1", "appearance.selection.apply.v1"],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-design-system",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage",
      "@molis-ai/molis-work-sync-journal"
    ]
  }),
  entry("horizontal/mainline", "@molis-ai/molis-work-contracts/services/mainline", {
    maturity: "slice",
    capabilities: [
      "background.tasks.v1",
      "mainline.items.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-storage"
    ]
  }),
  entry("horizontal/placement", "@molis-ai/molis-work-contracts/services/placement", {
    maturity: "production",
    capabilities: [
      "placement.describe.v1",
      "placement.links.v1",
      "placement.publish.v1",
      "placement.references.v1",
      "placement.operations.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-sync-journal"
    ]
  }),
  entry("horizontal/surfaces", "@molis-ai/molis-work-contracts/services/surface-composition", {
    maturity: "slice",
    capabilities: ["surfaces.candidates", "surfaces.compose", "surfaces.correct", "surfaces.home-layout.v1"],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk"]
  }),
  // The plugin studio is a platform capability (47-1 C, user 2026-11-22): only the plugins it makes are plugins.
  entry("horizontal/plugin-studio", "@molis-ai/molis-work-contracts/platform/plugin", {
    maturity: "slice",
    capabilities: [
      "plugin-builder.ui.v1",
      "plugin-studio.drafts.v1",
      "plugin-studio.build.v1",
      "plugin-studio.sandbox.v1",
      "plugin-studio.session.v1"
    ],
    // The build bundles a draft as the plugin command line does, and checks its interface words with the same checker.
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-cli", "@molis-ai/molis-work-plugin-sdk", "@molis-ai/molis-work-storage", "@molis-ai/molis-work-translation-check"]
  }),
  entry("horizontal/sessions", "@molis-ai/molis-work-contracts/services/sessions", {
    maturity: "slice",
    capabilities: [
      "sessions.list.v1",
      "sessions.history.v1",
      "sessions.scope.v1",
      "sessions.attribution.v1",
      "sessions.search.v1",
      "sessions.control.v1",
      "sessions.handoff.v1",
      "sessions.follow.v1",
      "sessions.board.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-host-base",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-service-runtime-host",
      "@molis-ai/molis-work-storage"
    ]
  }),
  entry("tooling/plugin-cli", "@molis-ai/molis-work-contracts/platform/tooling", {
    maturity: "production",
    capabilities: [
      "plugin.manifest.validate.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-plugin-runtime",
      "@molis-ai/molis-work-plugin-sdk",
      "@molis-ai/molis-work-translation-check"
    ],
    extraDependencies: { esbuild: "^0.28.2" }
  }),
  entry("tooling/translation-check", "@molis-ai/molis-work-contracts/platform/ui", {
    maturity: "production",
    capabilities: ["translation.check.v1"],
    extraWorkspaceDependencies: ["@molis-ai/molis-work-plugin-sdk"],
    extraDependencies: { typescript: "^5.8.0" }
  }),
  entry("tooling/design-board", "@molis-ai/molis-work-contracts/platform/ui", {
    maturity: "production",
    capabilities: [
      "design-board.catalog.v1"
    ],
    extraWorkspaceDependencies: [
      "@molis-ai/molis-work-design-system",
      "@molis-ai/molis-work-module-shelf",
      "@molis-ai/molis-work-plugin-coding",
      "@molis-ai/molis-work-plugin-diff",
      "@molis-ai/molis-work-plugin-sdk"
    ]
  }),
  ...pluginPackageEntries(REPOSITORY_ROOT),
];

export const WORKSPACE_GLOBS = [
  "apps/*",
  "packages/*",
  "modules/*",
  "horizontal/*",
  ...PLUGIN_ROOTS.map(parent => `${parent}/*`),
  "tooling/plugin-cli",
  "tooling/translation-check",
  "tooling/design-board",
];

const CONTRACT_SUBPATHS = [
  ...WORKSPACE_PACKAGES.filter((item) => item.kind === "module").map((item) => item.contract),
  ...WORKSPACE_PACKAGES.filter((item) => item.kind === "horizontal").map((item) => item.contract),
  ...WORKSPACE_PACKAGES.map((item) => item.contract).filter((value) => value.includes("/platform/")),
];

function readJson(filePath) {
  return JSON.parse(fs.readFileSync(filePath, "utf8"));
}

function filesUnder(directory, filename) {
  if (!fs.existsSync(directory)) return [];
  const result = [];
  for (const name of fs.readdirSync(directory)) {
    if (name === "node_modules" || name === "dist" || name === "target" || name === "gen") continue;
    if (path.basename(directory) === "src-tauri" && name === "resources") continue;
    const child = path.join(directory, name);
    const stat = fs.lstatSync(child);
    if (stat.isSymbolicLink()) continue;
    if (stat.isDirectory()) result.push(...filesUnder(child, filename));
    else if (name === filename) result.push(child);
  }
  return result;
}

export function checkWorkspacePackages(repositoryRoot) {
  const errors = [...REGISTRY_ERRORS];
  const names = new Set();
  const expectedPaths = new Set(WORKSPACE_PACKAGES.map((item) => item.path));
  const contractsPath = path.join(repositoryRoot, "packages/contracts/package.json");
  const contractsManifest = fs.existsSync(contractsPath) ? readJson(contractsPath) : null;

  for (const item of WORKSPACE_PACKAGES) {
    const packageRoot = path.join(repositoryRoot, item.path);
    const requiredFiles = ["package.json", "tsconfig.json", "README.md", "src/index.ts"];
    for (const relativeFile of requiredFiles) {
      if (!fs.existsSync(path.join(packageRoot, relativeFile))) {
        errors.push(`${item.path}: missing ${relativeFile}`);
      }
    }
    if (!fs.existsSync(path.join(packageRoot, "package.json"))) continue;

    const manifest = readJson(path.join(packageRoot, "package.json"));
    if (manifest.name !== item.name) errors.push(`${item.path}: package name mismatch`);
    if (names.has(manifest.name)) errors.push(`${item.path}: duplicate package name ${manifest.name}`);
    names.add(manifest.name);
    if (manifest.private !== true) errors.push(`${item.path}: package must remain private in F2`);
    if (manifest.version !== "0.0.0") errors.push(`${item.path}: package version must be 0.0.0 in F2`);
    // The registry is the only writer of a non-plugin package's metadata (W5-15); a built-in plugin writes its own narrow block.
    if (item.kind !== "plugin" && manifest["molis-work"] !== undefined) {
      errors.push(`${item.path}: non-plugin package must not declare molis-work metadata; scripts/workspace-packages.mjs is its only writer`);
    }
    const dependencies = Object.entries(manifest.dependencies ?? {}).sort(([left], [right]) => left.localeCompare(right));
    const expectedDependencies = item.path === "packages/contracts"
      ? []
      : [
          ...["@molis-ai/molis-work-contracts", ...item.extraWorkspaceDependencies]
            .map((name) => [name, "workspace:*"]),
          ...Object.entries(item.extraDependencies),
        ].sort(([left], [right]) => left.localeCompare(right));
    if (JSON.stringify(dependencies) !== JSON.stringify(expectedDependencies)) {
      errors.push(`${item.path}: workspace dependency boundary does not match its declared migration slice`);
    }
    const optionalDependencies = Object.entries(manifest.optionalDependencies ?? {}).sort(([left], [right]) => left.localeCompare(right));
    const expectedOptionalDependencies = Object.entries(item.extraOptionalDependencies ?? {}).sort(([left], [right]) => left.localeCompare(right));
    if (JSON.stringify(optionalDependencies) !== JSON.stringify(expectedOptionalDependencies)) {
      errors.push(`${item.path}: optional dependency boundary does not match its declared migration slice`);
    }
    if (!manifest.scripts?.build || !manifest.scripts?.typecheck) {
      errors.push(`${item.path}: missing build/typecheck scripts`);
    }
    if (!manifest.exports?.["."]?.types || !manifest.exports?.["."]?.import) {
      errors.push(`${item.path}: missing public export entrypoint`);
    } else if (
      !manifest.exports["."].types.startsWith("./dist/") ||
      !manifest.exports["."].import.startsWith("./dist/")
    ) {
      errors.push(`${item.path}: public export must resolve through dist, not a source deep import`);
    }

    const readmePath = path.join(packageRoot, "README.md");
    if (fs.existsSync(readmePath)) {
      const readme = fs.readFileSync(readmePath, "utf8");
      errors.push(...checkDevRequirements(repositoryRoot, item, readme, manifest));
    }
  }

  errors.push(...checkPackageOwners(repositoryRoot, WORKSPACE_PACKAGES));

  const packageJsonFiles = [
    ...filesUnder(path.join(repositoryRoot, "apps"), "package.json"),
    ...filesUnder(path.join(repositoryRoot, "packages"), "package.json"),
    ...filesUnder(path.join(repositoryRoot, "modules"), "package.json"),
    ...filesUnder(path.join(repositoryRoot, "horizontal"), "package.json"),
    ...filesUnder(path.join(repositoryRoot, "plugins"), "package.json"),
    ...filesUnder(path.join(repositoryRoot, "tooling"), "package.json"),
  ];
  for (const packageJson of packageJsonFiles) {
    const relativePackage = path.relative(repositoryRoot, path.dirname(packageJson));
    if (!expectedPaths.has(relativePackage)) errors.push(`unexpected workspace package ${relativePackage}`);
  }

  if (contractsManifest) {
    for (const contract of new Set(CONTRACT_SUBPATHS)) {
      const subpath = contract.replace("@molis-ai/molis-work-contracts", ".");
      if (!contractsManifest.exports?.[subpath]) errors.push(`contracts: missing export ${subpath}`);
    }
  }

  const workspaceFile = path.join(repositoryRoot, "pnpm-workspace.yaml");
  if (fs.existsSync(workspaceFile)) {
    const workspace = fs.readFileSync(workspaceFile, "utf8");
    for (const glob of WORKSPACE_GLOBS) {
      if (!workspace.includes(`'${glob}'`) && !workspace.includes(`\"${glob}\"`)) {
        errors.push(`pnpm-workspace.yaml: missing ${glob}`);
      }
    }
  } else {
    errors.push("missing pnpm-workspace.yaml");
  }

  return {
    packageCount: WORKSPACE_PACKAGES.length,
    uniquePackageNames: names.size,
    contractSubpaths: Object.keys(contractsManifest?.exports ?? {}).filter((key) => key !== ".").length,
    errors,
  };
}

if (isMainScript(import.meta.url)) {
  const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
  const result = checkWorkspacePackages(repositoryRoot);
  console.log(JSON.stringify(result, null, 2));
  if (result.errors.length > 0) process.exitCode = 1;
}
