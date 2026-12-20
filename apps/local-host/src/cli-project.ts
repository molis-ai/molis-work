import { newCallId, withCallId } from "@molis-ai/molis-work-kernel";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { existsSync, realpathSync } from "node:fs";
import path from "node:path";
import { readProductEnv, readStorageSpace, resolveHomeDirectory } from "@molis-ai/molis-work-storage";
import { resolveConfiguredHome } from "./product-home.js";
import { bindStandaloneReviewActions, catalogManagementProject, catalogManagementProjects, residentManagementActions, reviewOnly } from "./management-action-client.js";
import {cliAccountUncertain,connectResidentAccount,type ResidentAccountConnection} from "./resident-account-connection.js";
import {NATIVE_SESSION_FILE} from "./personal-native-session.js";
import {WEB_CONTROL_TOKEN_RELATIVE_PATH} from "./web-control-token.js";
import { homeHostUrl } from "./host-endpoint.js";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { namedDatabasePath, prepareLocalProjectStorage } from "./project-storage.js";
import { createMolisWorkLocalHost, type MolisWorkLocalHost } from "./project-host.js";
import { molisWorkHostProjectReference } from "./host-project-reference.js";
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

export async function runV1CliScoped(args: string[], options: V1CliOptions): Promise<number> {
  const operation = args[0];
  if (!operation || operation === "--help" || operation === "-h") {
    printV1Help();
    return 0;
  }
  // A flag right after a valueless --db or --project would be read as its value and name a database after the flag (`--json`).
  const flagValue = value(args, "--db"), projectValue = value(args, "--project")?.trim();
  let home = options.homeDirectory ?? resolveConfiguredHome();
  const named = projectValue && !projectValue.startsWith("--") ? catalogProjectNamed(home, projectValue) : undefined;
  const typed = flagValue?.startsWith("--") ? undefined : namedDatabasePath(flagValue);
  const location = named?.database_path ?? typed;
  if (!location) throw new ActionError("actions.input_invalid", "Project database required", { text_key: "workbench.cli.protocol-db-required" });
  if (named && typed && !sameFile(named.database_path, typed)) throw new ActionError("actions.scope_mismatch", "Project database mismatch", { text_key: "workbench.cli.protocol-project-mismatch" });
  const origin=options.actionServiceUrl??readProductEnv("WEB_URL")??homeHostUrl(home);
  let connected:ResidentAccountConnection|undefined;
  let allowLocalFallback=!!options.localHost||options.homeDirectory!==undefined;
  const storage = prepareLocalProjectStorage(location, "existing");
  const { databasePath } = storage;
  if(!options.localHost&&databaseInHome(home,databasePath)){
    const required=options.homeDirectory===undefined&&readStorageSpace(home)?.kind!=="personal";
    if(required||existsSync(path.join(home,NATIVE_SESSION_FILE))||existsSync(path.join(home,WEB_CONTROL_TOKEN_RELATIVE_PATH))){
      connected=await connectResidentAccount(home,origin,cliAccountUncertain,options.signal,required);home=connected.homeDirectory;
      if(connected.installation)allowLocalFallback=false;
      if(!databaseInHome(home,databasePath))throw new ActionError("actions.scope_mismatch","Project database belongs to another account", { text_key: "workbench.cli.protocol-account-mismatch" });
    }
  }
  const homeDatabase = databaseInHome(home, databasePath);
  if (storage.status === "missing") {
    throw new ActionError("actions.missing", "Project database missing", { text_key: "workbench.cli.protocol-db-missing", text_args: { path: databasePath } });
  }
  const input = payload(args);
  let localHost = options.localHost;
  const ownsLocalHost = !options.localHost;
  let reference = molisWorkHostProjectReference({
    databasePath,
    projectId: String(input.project_id ?? value(args, "--project-id") ?? named?.project_id ?? `database:${databasePath}`),
  });
  let homeProject = false;
  const fallback = () => {
    if(!allowLocalFallback&&homeDatabase)throw new ActionError("actions.service_unavailable","Project Host disconnected", { text_key: "workbench.cli.protocol-host-disconnected" });
    if (homeProject || homeDatabase) ensureHomeStorageOwner(localHost ??= createMolisWorkLocalHost({ homeDirectory: home }), home, preflightMemoryHome);
    return bindStandaloneReviewActions(localHost ??= createMolisWorkLocalHost(), reference, options.signal);
  };
  try {
    return await withCallId(newCallId(), async () => {
      const project = options.localHost && !options.actionServiceUrl ? undefined : catalogManagementProject(home, databasePath);
      homeProject = Boolean(project);
      if(connected&&!project&&!allowLocalFallback)throw new ActionError("actions.scope_mismatch","Unregistered project database", { text_key: "workbench.cli.protocol-unregistered" });
      if (project && project.project_id !== reference.project_id) throw new ActionError("actions.scope_mismatch", "Project database mismatch", { text_key: "workbench.cli.protocol-project-mismatch" });
      if (project) reference = molisWorkHostProjectReference({ databasePath: project.database_path, projectId: project.project_id });
      const actions = project ? reviewOnly(residentManagementActions({ home, databasePath: project.database_path, projectId: project.project_id,
        origin,controlToken:connected?.controlToken, signal: options.signal, fallback,
        uncertain: stage => cliText(stage === "interrupted" ? "workbench.cli.management-interrupted" : "workbench.cli.management-incomplete") })) : fallback();
      return dispatchCliProjectCommand(actions, args, input);
    });
  } finally { if (ownsLocalHost) await localHost?.close(); }
}

/**
 * `--project <id|name>` (BLIND-15): the Home's catalog names the project's library, so nobody types its path. An id is taken before a name;
 * a name that several projects share is refused with each of their ids, for the person to pick one.
 */
function catalogProjectNamed(home: string, wanted: string): { readonly project_id: string; readonly database_path: string } {
  const projects = catalogManagementProjects(home);
  const byId = projects.find(project => project.project_id === wanted);
  const matches = byId ? [byId] : projects.filter(project => project.display_name === wanted);
  if (matches.length === 0) throw new ActionError("actions.missing", "Project not found", { text_key: "workbench.cli.protocol-project-unknown", text_args: { project: wanted } });
  if (matches.length > 1) {
    throw new ActionError("actions.subject_ambiguous", "Ambiguous project name", { text_key: "workbench.cli.protocol-project-ambiguous", text_args: { project: wanted, candidates: listArg(matches.map(project => project.project_id)) } });
  }
  return { project_id: matches[0]!.project_id, database_path: matches[0]!.database_path };
}

const sameFile = (a: string, b: string) => existsSync(a) && existsSync(b) ? realpathSync(a) === realpathSync(b) : path.resolve(a) === path.resolve(b);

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
