import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { readProductEnv, readStorageSpace, resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { runWithLocalCliLocale } from "./cli-locale.js";
import { resolveConfiguredHome } from "./product-home.js";
import { bindStandaloneReviewActions, catalogManagementProject, residentManagementActions, reviewOnly, upgradeOlderCatalog } from "./management-action-client.js";
import {connectResidentAccount,type ResidentAccountConnection} from "./resident-account-connection.js";
import {NATIVE_SESSION_FILE} from "./personal-native-session.js";
import {WEB_CONTROL_TOKEN_RELATIVE_PATH} from "./web-control-token.js";
import { homeHostUrl } from "./host-endpoint.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { namedDatabasePath, prepareLocalProjectStorage } from "./project-storage.js";
import { createMolisWorkLocalHost, molisWorkHostProjectReference, type MolisWorkLocalHost } from "./project-host.js";
import { ensureHomeStorageOwner } from "./home-storage-lifetime.js";
import { preflightMemoryHome } from "./memory/memory-initialization.js";
import { cliText, dispatchCliProjectCommand, cliFlagValue as value,
  readCliJsonPayload as payload, printV1Help } from "@molis-ai/molis-work-app-cli";

export interface V1CliOptions {
  localHost?: MolisWorkLocalHost;
  homeDirectory?: string;
  actionServiceUrl?: string;
  signal?: AbortSignal;
}

export function runV1Cli(args: string[], options: V1CliOptions = {}): Promise<number> {
  return runWithLocalCliLocale(options.homeDirectory, args, () => runV1CliScoped(args, options));
}

async function runV1CliScoped(args: string[], options: V1CliOptions): Promise<number> {
  const operation = args[0];
  if (!operation || operation === "--help" || operation === "-h") {
    printV1Help();
    return 0;
  }
  // A flag right after a valueless --db would be read as its value and name a database after the flag (`--json`).
  const flagValue = value(args, "--db");
  const location = flagValue?.startsWith("--") ? undefined : namedDatabasePath(flagValue);
  if (!location) throw new Error(cliText("workbench.cli.protocol-db-required"));
  let home = options.homeDirectory ?? resolveConfiguredHome();
  const origin=options.actionServiceUrl??readProductEnv("WEB_URL")??homeHostUrl(home);
  let connected:ResidentAccountConnection|undefined;
  let allowLocalFallback=!!options.localHost||options.homeDirectory!==undefined;
  const storage = prepareLocalProjectStorage(location, "existing");
  const { databasePath } = storage;
  if(!options.localHost&&databaseInHome(home,databasePath)){
    const required=options.homeDirectory===undefined&&readStorageSpace(home)?.kind!=="personal";
    if(required||existsSync(path.join(home,NATIVE_SESSION_FILE))||existsSync(path.join(home,WEB_CONTROL_TOKEN_RELATIVE_PATH))){
      connected=await connectResidentAccount(home,origin,options.signal,required);home=connected.homeDirectory;
      if(connected.installation)allowLocalFallback=false;
      if(!databaseInHome(home,databasePath))throw new ActionError("actions.scope_mismatch",cliText("workbench.cli.protocol-account-mismatch"));
    }
  }
  const homeDatabase = databaseInHome(home, databasePath);
  if (storage.status === "missing") {
    throw new Error(cliText("workbench.cli.protocol-db-missing", { path: databasePath }));
  }
  const input = payload(args);
  let localHost = options.localHost;
  const ownsLocalHost = !options.localHost;
  let reference = molisWorkHostProjectReference({
    databasePath,
    projectId: String(input.project_id ?? value(args, "--project-id") ?? `database:${databasePath}`),
  });
  let homeProject = false;
  const fallback = () => {
    if(!allowLocalFallback&&homeDatabase)throw new ActionError("actions.service_unavailable",cliText("workbench.cli.protocol-host-disconnected"));
    if (homeProject || homeDatabase) ensureHomeStorageOwner(localHost ??= createMolisWorkLocalHost({ homeDirectory: home }), home, preflightMemoryHome);
    return bindStandaloneReviewActions(localHost ??= createMolisWorkLocalHost(), reference, options.signal);
  };
  try {
    return await withCallId(newCallId(), async () => {
      // Not left to `fallback`: it only takes the lock for a database inside the Home, and the catalog here may belong to a project outside it.
      if (!options.localHost || options.actionServiceUrl) upgradeOlderCatalog(home, () => {
        ensureHomeStorageOwner(localHost ??= createMolisWorkLocalHost({ homeDirectory: home }), home, preflightMemoryHome);
        process.stderr.write(`${cliText("workbench.cli.protocol-catalog-upgraded")}\n`);
      });
      const project = options.localHost && !options.actionServiceUrl ? undefined : catalogManagementProject(home, databasePath);
      homeProject = Boolean(project);
      if(connected&&!project&&!allowLocalFallback)throw new ActionError("actions.scope_mismatch",cliText("workbench.cli.protocol-unregistered"));
      if (project && project.project_id !== reference.project_id) throw new ActionError("actions.scope_mismatch", cliText("workbench.cli.protocol-project-mismatch"));
      if (project) reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const actions = project ? reviewOnly(residentManagementActions({ home, databasePath: project.database_path, projectId: project.project_id,
        origin,controlToken:connected?.controlToken, signal: options.signal, fallback })) : fallback();
      return dispatchCliProjectCommand(actions, args, input);
    });
  } finally { if (ownsLocalHost) await localHost?.close(); }
}

/** Resolve the existing ancestor too: an alias outside Home can still name a Home database that does not exist yet. */
function databaseInHome(home: string, database: string): boolean {
  const suffix: string[] = [];
  let ancestor = database;
  while (!existsSync(ancestor)) {
    suffix.unshift(path.basename(ancestor));
    ancestor = path.dirname(ancestor);
  }
  const target = path.resolve(realpathSync(ancestor), ...suffix);
  const root = resolveHomeDirectory(home);
  const relative = path.relative(root, target);
  return relative === "" || relative !== ".." && !relative.startsWith(".." + path.sep) && !path.isAbsolute(relative);
}
