import { mkdirSync, mkdtempSync, realpathSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { characterErrors, type CharacterContent, type CharacterImportRuntimeId } from "@molis-ai/molis-work-contracts/modules/characters";
import { directoryReadOnly, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import { createCharactersOwner, type CharacterLaunchControl, type CharacterRunRecord, type CharactersImportPorts } from "@molis-ai/molis-work-module-characters";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";
import { openOwnPromptTexts } from "@molis-ai/molis-work-service-prompts";
import { CHARACTER_EXTERNAL_RUN, CHARACTER_PACKAGE_GUIDE } from "./agent-definitions/system-prompts.js";
import { folderBusyNotice } from "./directory-access.js";
import { resolveConfiguredHome } from "./product-home.js";
import { readWorkbenchText, resolveActionErrorText } from "@molis-ai/molis-work-host-base";

/** The Home's Characters, with the prompt register's tables keeping what the roles are told. */
export const charactersOwner = createCharactersOwner(openOwnPromptTexts);
/** The person's own roles in use, by name. They are the Home's: no project has to be open for it. */
export function personRoles(homeDirectory: string, actorId: string): { id: string; title: string }[] {
  const handle = charactersOwner.open(resolveConfiguredHome(homeDirectory), actorId);
  try { return handle.service.list().filter(one => one.state === "active").map(({ character_id, title }) => ({ id: character_id, title })); } finally { handle.close(); }
}

/** The plugins' roles the person turned off in this project, by `characterRefKey`: the Assistant's own list of them leaves these out, and the AI kit says so. */
export function pluginRolesOff(homeDirectory: string | undefined, actorId: string, projectId: string): ReadonlySet<string> {
  const handle = charactersOwner.open(resolveConfiguredHome(homeDirectory), actorId);
  try { return handle.service.roles.pluginRolesOff(projectId); } finally { handle.close(); }
}

/** Interactive invocations deliberately preserve the original trust and permission prompts. */
export function characterToolArgs(runtime: CharacterImportRuntimeId, cwd: string, prompt: string): string[] {
  return externalTool(runtime).character_import.argv_template.map(arg => arg === "{prompt}" ? prompt : arg === "{cwd}" ? cwd : arg);
}

function writeCharacterBundle(home: string, character: CharacterContent): { path: string; prompt: string } {
  const root = join(home, "characters", "runs");
  mkdirSync(root, { recursive: true, mode: 0o700 });
  const path = mkdtempSync(join(root, "character-"));
  const snapshot = character.import_snapshot!;
  const rules = snapshot.rules.map((rule, index) => {
    const name = `rules/${index + 1}.md`;
    mkdirSync(dirname(join(path, name)), { recursive: true, mode: 0o700 });
    writeFileSync(join(path, name), rule.content, { mode: 0o600 });
    return { ...rule, content: undefined, file: name };
  });
  const skills = snapshot.skills.map((skill, index) => {
    const directory = `skills/${index + 1}`;
    for (const file of skill.files) {
      const target = join(path, directory, file.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content, { mode: 0o600 });
    }
    return { name: skill.name, description: skill.description, source: skill.path, directory };
  });
  const guide = [
    `# Character: ${character.title}`,
    CHARACTER_PACKAGE_GUIDE.body,
    `## Import Source\n${JSON.stringify({ runtime: snapshot.runtime_id, config_root: snapshot.config_root, project_root: snapshot.project_root, captured_at: snapshot.captured_at })}`,
    `## Rules\n${JSON.stringify(rules, null, 2)}`,
    `## Skills\n${JSON.stringify(skills, null, 2)}`,
    `## Additional User Instructions\n${character.instructions || "(none)"}`,
  ].join("\n\n");
  writeFileSync(join(path, "CHARACTER.md"), guide, { mode: 0o600 });
  writeFileSync(join(path, "character.json"), JSON.stringify(character), { mode: 0o600 });
  return { path, prompt: `${CHARACTER_EXTERNAL_RUN.body}\n\n${JSON.stringify({ character: character.title, guide: join(path, "CHARACTER.md") })}` };
}

function sameRequest(previous: CharacterRunRecord, owner: { actorId: string; projectId: string }, content: CharacterContent,
  input: { workspace_id: string; task: string }): boolean {
  return previous.owner_actor_id === owner.actorId && previous.project_id === owner.projectId && previous.character_id === content.character_id
    && previous.task === input.task && previous.workspace_id === input.workspace_id;
}

/** The terminal an imported Character runs in, opened by this Home's one launcher (`openTerminal`) under the run's own request. */
export interface CharacterTerminal {
  panelId(requestId: string): string;
  open(input: { request_id: string; title: string; tool: CharacterImportRuntimeId; executable: string; args: readonly string[]; cwd: string }, control?: CharacterLaunchControl): Promise<void>;
}

export function characterRuns(options: { home: string; actorId: string; projectId: string; workspaces(): Promise<readonly ProjectWorkspaceRef[]>;
  writable(workspaceId: string): Promise<boolean>;
  prepare?(workspaceId: string): Promise<void>;
  terminal: CharacterTerminal; executable(runtime: CharacterImportRuntimeId): string | null }): Pick<CharactersImportPorts, "execution" | "launch" | "runs"> {
  const runs = <T>(action: (store: ReturnType<typeof charactersOwner.openRuns>["runs"]) => T): T => {
    const handle = charactersOwner.openRuns(options.home, options.actorId, options.projectId);
    try { return action(handle.runs); } finally { handle.close(); }
  };
  const present = (run: CharacterRunRecord["run"]) => run.status === "failed"
    ? { ...run, status_message: resolveActionErrorText(JSON.parse(run.status_message!)) ?? readWorkbenchText("common.error.internal") }
    : run.status === "dispatched"
      ? { ...run, status_message: readWorkbenchText("workbench.characters.native-dispatched") }
      : run;
  return {
    execution: async content => ({ executable: content.import_snapshot ? options.executable(content.import_snapshot.runtime_id) : null,
      workspaces: (await options.workspaces()).map(({ workspace_id, canonical_path }) => ({ workspace_id, canonical_path })), notice: readWorkbenchText("workbench.characters.native-notice") }),
    runs: async characterId => runs(store => store.list(characterId).map(present)),
    async launch(content, input, control) {
      if (!content.import_snapshot) throw characterErrors.invalid("Native execution requires an imported character", { key: "workbench.characters.error.not-imported" });
      const snapshot = content.import_snapshot;
      const incomplete = snapshot.skills.filter(skill => skill.incomplete);
      if (incomplete.length) throw characterErrors.invalid("Incomplete skill resources prevent native execution", { key: "workbench.characters.error.incomplete", args: { skills: listArg(incomplete.map(skill => skill.name)) } });
      if (typeof input.task !== "string" || !input.task.trim()) throw characterErrors.invalid("Empty native task", { key: "workbench.characters.must-enter-task" });
      if (typeof input.request_id !== "string" || !/^[a-zA-Z0-9-]{20,80}$/.test(input.request_id)) throw characterErrors.invalid("Invalid native request id", { key: "common.error.invalid" });
      const workspace = (await options.workspaces()).find(item => item.workspace_id === input.workspace_id);
      if (!workspace) throw characterErrors.invalid("Workspace outside the project", { key: "workbench.characters.error.choose-folder" });
      if (!await options.writable(workspace.workspace_id)) throw directoryReadOnly(workspace.workspace_id);
      const executable = options.executable(snapshot.runtime_id);
      if (!executable) throw characterErrors.invalid("External executable not found", { key: "workbench.characters.error.install-tool" });
      await control?.beforeStart();
      await options.prepare?.(workspace.workspace_id);
      const cwd = realpathSync(workspace.canonical_path);
      const source = snapshot.project_root;
      if (source) {
        const path = relative(realpathSync(source), cwd);
        if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw characterErrors.invalid("Project-specific character outside its source project", { key: "workbench.characters.error.wrong-project" });
      }
      control?.assert_current();
      const panelId = options.terminal.panelId(input.request_id), spawn = { panelId, attachOnly: true } as const;
      const begun = runs(store => {
        const previous = store.byPanel(panelId);
        if (previous) {
          if (!sameRequest(previous, options, content, input)) throw characterErrors.invalid("Native request already bound to another task", { key: "workbench.characters.error.request-used" });
          return { previous: present(previous.run) };
        }
        const bundle = writeCharacterBundle(options.home, content);
        return { bundle, run: store.start({ panel_id: panelId, title: content.title, workspace_path: cwd, character_id: content.character_id,
          task: input.task, workspace_id: workspace.workspace_id, runtime_id: snapshot.runtime_id, bundle_path: bundle.path }).run };
      });
      if (begun.previous) return { run: begun.previous, spawn };
      const { bundle, run } = begun;
      try {
        await options.terminal.open({ request_id: input.request_id, title: content.title, tool: snapshot.runtime_id, executable, cwd,
          args: characterToolArgs(snapshot.runtime_id, cwd, bundle.prompt + "\n\nTask:\n" + input.task) }, control);
      } catch (error) {
        const failure = error instanceof ActionError ? error : new ActionError("actions.execution_failed", "Native character launch failed", {
          text_key: "workbench.characters.error.launch-failed", cause: error,
        });
        runs(store => store.settle(run, "failed", JSON.stringify({ code: failure.code, text_key: failure.text_key, text_args: failure.text_args })));
        throw failure;
      }
      const busy = folderBusyNotice(options.home, cwd);
      return { run: runs(store => store.settle(run, "dispatched", readWorkbenchText("workbench.characters.native-dispatched"))), spawn, ...(busy ? { folder_busy: busy } : {}) };
    },
  };
}
