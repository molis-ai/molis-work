import { ActionError } from "@molis-ai/molis-work-contracts/platform/actions";
import { readWorkbenchText, resolveActionErrorText } from "./ui-error-words.js";
import { charactersStore } from "./characters-store.js";
import { externalTool } from "@molis-ai/molis-work-contracts/platform/external-tools";
import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { characterErrors, type CharacterContent, type CharacterImportRuntimeId } from "@molis-ai/molis-work-contracts/modules/characters";
import { directoryReadOnly, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { CharactersImportPorts, CharacterRunRecord } from "@molis-ai/molis-work-module-characters";
import type { PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
import { localSearchPath } from "@molis-ai/molis-work-service-runtime-host";
import { folderBusyNotice } from "./folder-busy.js";
import { listArg } from "@molis-ai/molis-work-plugin-sdk/ui";

const CHARACTER_NATIVE_NOTICE = "外部 AI 工具使用它自己的账号、模型与权限，并读取电脑上的规则、插件和扩展连接。Molis Work 会传入本次角色配置与补充要求；请在下方终端中确认权限与回答提问（内置工具限制仅对 Molis Work 内置 AI 生效）。";

/** Interactive invocations deliberately preserve the original trust and permission prompts. */
export function characterNativeArgs(runtime: CharacterImportRuntimeId, cwd: string, prompt: string): string[] {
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
      // Snapshot parsing at the Artifact boundary has already checked every relative path.
      const target = join(path, directory, file.path);
      mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
      writeFileSync(target, file.encoding === "base64" ? Buffer.from(file.content, "base64") : file.content, { mode: 0o600 });
    }
    return { name: skill.name, description: skill.description, source: skill.path, directory };
  });
  const guide = [
    `# Character: ${character.title}`,
    "This is the fixed Character package selected by the user. Read the listed rule files first, then read each skill's SKILL.md and relative resources as needed. Preserve each rule's original directory scope and conditions; do not expand permissions. If any packaged rule conflicts with live local configuration, inform the user instead of silently dropping it.",
    `## Import Source\n${JSON.stringify({ runtime: snapshot.runtime_id, config_root: snapshot.config_root, project_root: snapshot.project_root, captured_at: snapshot.captured_at })}`,
    `## Rules\n${JSON.stringify(rules, null, 2)}`,
    `## Skills\n${JSON.stringify(skills, null, 2)}`,
    `## Additional User Instructions\n${character.instructions || "(none)"}`,
  ].join("\n\n");
  writeFileSync(join(path, "CHARACTER.md"), guide, { mode: 0o600 });
  writeFileSync(join(path, "character.json"), JSON.stringify(character), { mode: 0o600 });
  return { path, prompt: `Use the user-selected Character "${character.title}". Before starting, read ${JSON.stringify(join(path, "CHARACTER.md"))}, then read the rules it lists and the pinned skill files and attachments needed for the task. Do not substitute live files from the original configuration directory for this snapshot; native permissions, trust, and authorization checks remain in effect.` };
}

/** Whether a run found under a request's panel answers this same request; a lost response may only reattach to it. */
function sameRequest(previous: CharacterRunRecord, owner: { actorId: string; projectId: string }, content: CharacterContent,
  input: { workspace_id: string; task: string }): boolean {
  return previous.owner_actor_id === owner.actorId && previous.project_id === owner.projectId && previous.character_id === content.character_id
    && previous.task === input.task && previous.workspace_id === input.workspace_id;
}

/**
 * Native launches use the Character content admitted at startup. Characters records each run in its own store (`charactersStore.openRuns`). The terminal
 * is reached by the run's panel alone, so nothing of the run goes to the Sessions registry and its output is not recorded.
 * A native Agent writes where it runs, so it starts only in a read-write folder of the project (SSC-15): a read-only one is refused.
 */
export function characterNativeExecution(options: { home: string; actorId: string; projectId: string; workspaces(): Promise<readonly ProjectWorkspaceRef[]>;
  /** Whether this folder of the project is read-write now: only such a folder may a native run start in (batch 113 D-10). */
  writable(workspaceId: string): Promise<boolean>;
  /** Makes the folder on disk if it is a default location not made yet, before a run starts there (§3 「碰磁盘的调用方」). */
  prepare?(workspaceId: string): Promise<void>;
  spawn(request: PtySpawnRequest): PtySpawnResult; executable(runtime: CharacterImportRuntimeId): string | null }): Pick<CharactersImportPorts, "execution" | "launch" | "runs"> {
  const runs = <T>(action: (store: ReturnType<typeof charactersStore.openRuns>["runs"]) => T): T => {
    const handle = charactersStore.openRuns(options.home, options.actorId, options.projectId);
    try { return action(handle.runs); } finally { handle.close(); }
  };
  // The run store has one text column for status. A failed launch keeps the refusal there until a reader asks for it.
  const present = (run: CharacterRunRecord["run"]) => run.status === "failed"
    ? { ...run, status_message: resolveActionErrorText(JSON.parse(run.status_message!)) ?? readWorkbenchText("common.error.internal") } : run;
  return {
    execution: async content => ({ executable: content.import_snapshot ? options.executable(content.import_snapshot.runtime_id) : null,
      workspaces: (await options.workspaces()).map(({ workspace_id, canonical_path }) => ({ workspace_id, canonical_path })), notice: CHARACTER_NATIVE_NOTICE }),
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
      // The terminal it starts in gets the person's login environment, read once: wait for that read, as the other terminal callers do,
      // so a run right after a cold start does not get the minimal one.
      await localSearchPath();
      await control?.beforeStart();
      // The caller still may: a default location not made yet is made for the run (§3 「碰磁盘的调用方」), then read where it is.
      await options.prepare?.(workspace.workspace_id);
      const cwd = realpathSync(workspace.canonical_path);
      const source = snapshot.project_root;
      if (source) {
        const path = relative(realpathSync(source), cwd);
        if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw characterErrors.invalid("Project-specific character outside its source project", { key: "workbench.characters.error.wrong-project" });
      }
      control?.assert_current();
      // From here on nothing waits: the record, the bundle and the dispatch happen for the call that was just checked.
      const panelId = `character-${input.request_id}`, spawn = { panelId, attachOnly: true } as const;
      return runs(store => {
        const previous = store.byPanel(panelId);
        if (previous) {
          if (!sameRequest(previous, options, content, input)) throw characterErrors.invalid("Native request already bound to another task", { key: "workbench.characters.error.request-used" });
          // A lost HTTP response can only reattach; it never reruns a completed task.
          return { run: present(previous.run), spawn };
        }
        const bundle = writeCharacterBundle(options.home, content);
        const { run } = store.start({ panel_id: panelId, title: content.title, workspace_path: cwd, character_id: content.character_id,
          task: input.task, workspace_id: workspace.workspace_id, runtime_id: snapshot.runtime_id, bundle_path: bundle.path });
        try {
          options.spawn({ panelId, command: executable, args: characterNativeArgs(snapshot.runtime_id, cwd, bundle.prompt + "\n\nTask:\n" + input.task), cwd });
        } catch (error) {
          const failure = error instanceof ActionError ? error : new ActionError("actions.execution_failed", "Native character launch failed", {
            text_key: "workbench.characters.error.launch-failed", cause: error,
          });
          store.settle(run, "failed", JSON.stringify({ code: failure.code, text_key: failure.text_key, text_args: failure.text_args }));
          throw failure;
        }
        // A plugin's approved operation changing this folder right now is told, never refused: the person decides (batch 109-2 B4).
        const busy = folderBusyNotice(options.home, cwd);
        return { run: store.settle(run, "dispatched", "原生进程已派发。固定角色包读取指令已提供；实际加载与执行结果以终端为准。"), spawn, ...(busy ? { folder_busy: busy } : {}) };
      });
    },
  };
}
