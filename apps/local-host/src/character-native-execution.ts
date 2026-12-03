import { mkdirSync, mkdtempSync, writeFileSync, realpathSync } from "node:fs";
import { dirname, isAbsolute, join, relative } from "node:path";
import { characterErrors, type CharacterContent, type CharacterImportRuntimeId } from "@molis-ai/molis-work-contracts/modules/characters";
import { directoryInputOnly, type ProjectWorkspaceRef } from "@molis-ai/molis-work-contracts/modules/projects";
import type { ArtifactReference } from "@molis-ai/molis-work-contracts/modules/artifacts";
import { openCharacterRuns, type CharactersImportPorts, type CharacterRunRecord } from "@molis-ai/molis-work-module-characters";
import type { PtySpawnRequest, PtySpawnResult } from "@molis-ai/molis-work-contracts/services/runtime-host";
import { localSearchPath } from "@molis-ai/molis-work-service-runtime-host";
import { folderBusyNotice } from "./folder-busy.js";

const CHARACTER_NATIVE_NOTICE = "外部 AI 工具使用它自己的账号、模型与权限，并读取电脑上的规则、插件和扩展连接。Molis Work 会传入本次角色配置与补充要求；请在下方终端中确认权限与回答提问（内置工具限制仅对 Molis Work 内置 AI 生效）。";

/** Interactive invocations deliberately preserve the original trust and permission prompts. */
export function characterNativeArgs(runtime: CharacterImportRuntimeId, cwd: string, prompt: string): string[] {
  return runtime === "opencode" ? [cwd, "--prompt", prompt] : [prompt];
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
    "这是用户选定的固定角色包。先阅读所列规则文件，再按任务需要阅读技能的 SKILL.md 和相对资源。规则必须保留原目录范围与条件，不增加操作权限。若包内规则与本机实时配置冲突，应告知用户，不默默丢弃。",
    `## 导入来源\n${JSON.stringify({ runtime: snapshot.runtime_id, config_root: snapshot.config_root, project_root: snapshot.project_root, captured_at: snapshot.captured_at })}`,
    `## 规则清单\n${JSON.stringify(rules, null, 2)}`,
    `## 技能目录\n${JSON.stringify(skills, null, 2)}`,
    `## 用户补充指令\n${character.instructions || "（无）"}`,
  ].join("\n\n");
  writeFileSync(join(path, "CHARACTER.md"), guide, { mode: 0o600 });
  writeFileSync(join(path, "character.json"), JSON.stringify(character), { mode: 0o600 });
  return { path, prompt: `请使用用户选择的 Character「${character.title}」。开始前必须读取 ${JSON.stringify(join(path, "CHARACTER.md"))}，并读取其中列出的规则、按任务需要使用所列 Skills 的固定文件和附件。不要以原配置目录的实时文件替换这个快照；原生权限、信任和授权机制照常生效。` };
}

/** Whether a run found under a request's panel answers this same request; a lost response may only reattach to it. */
function sameRequest(previous: CharacterRunRecord, owner: { actorId: string; projectId: string }, content: CharacterContent, reference: ArtifactReference,
  input: { workspace_id: string; task: string }): boolean {
  return previous.owner_actor_id === owner.actorId && previous.project_id === owner.projectId && previous.character_id === content.character_id
    && previous.run.reference.artifact_id === reference.artifact_id && previous.run.reference.version === reference.version
    && previous.task === input.task && previous.workspace_id === input.workspace_id;
}

/**
 * Native launches of a published Character. Characters records each run in its own store (`openCharacterRuns`); the terminal
 * is reached by the run's panel alone, so nothing of the run goes to the Sessions registry and its output is not recorded.
 * A native Agent writes where it runs, so it starts only in the project's output (SSC-15): a folder that is only an input is refused.
 */
export function characterNativeExecution(options: { home: string; actorId: string; projectId: string; workspaces(): Promise<readonly ProjectWorkspaceRef[]>;
  /** The project's output directory, read now: the one folder a native run may start in. */
  output(): Promise<ProjectWorkspaceRef | null>;
  /** Makes the output on disk if it is a default output directory not made yet, before a run starts there (§3 「碰磁盘的调用方」). */
  prepare?(workspaceId: string): Promise<void>;
  spawn(request: PtySpawnRequest): PtySpawnResult; executable(runtime: CharacterImportRuntimeId): string | null }): Pick<CharactersImportPorts, "execution" | "launch" | "runs"> {
  const runs = <T>(action: (store: ReturnType<typeof openCharacterRuns>["runs"]) => T): T => {
    const handle = openCharacterRuns(options.home, options.actorId, options.projectId);
    try { return action(handle.runs); } finally { handle.close(); }
  };
  return {
    execution: async content => ({ executable: content.import_snapshot ? options.executable(content.import_snapshot.runtime_id) : null,
      workspaces: (await options.workspaces()).map(({ workspace_id, canonical_path }) => ({ workspace_id, canonical_path })), notice: CHARACTER_NATIVE_NOTICE }),
    runs: async characterId => runs(store => store.list(characterId)),
    async launch(content, reference, input, control) {
      if (!content.import_snapshot) throw characterErrors.invalid("此角色不是从外部 AI 工具导入的");
      const snapshot = content.import_snapshot;
      const incomplete = snapshot.skills.filter(skill => skill.reason?.startsWith("部分资源未读取"));
      if (incomplete.length) throw characterErrors.invalid(`以下技能资源未完整导入：${incomplete.map(skill => skill.name).join("、")}。请检查来源更新、修复读取问题或取消选择后重新导入；系统不会使用不完整的包启动任务。`);
      if (typeof input.task !== "string" || !input.task.trim() || input.task.length > 20_000) throw characterErrors.invalid("请填写本次任务（最多 20000 字）");
      if (typeof input.request_id !== "string" || !/^[a-zA-Z0-9-]{20,80}$/.test(input.request_id)) throw characterErrors.invalid("执行请求标识无效");
      const workspace = (await options.workspaces()).find(item => item.workspace_id === input.workspace_id);
      if (!workspace) throw characterErrors.invalid("请选择当前项目已添加的目录");
      if ((await options.output())?.workspace_id !== workspace.workspace_id) throw directoryInputOnly(workspace.workspace_id);
      const executable = options.executable(snapshot.runtime_id);
      if (!executable) throw characterErrors.invalid("电脑上未检测到对应的外部 AI 工具命令行程序，请先安装后再试；不会自动替换为其他工具");
      // The terminal it starts in gets the person's login environment, read once: wait for that read, as the other terminal callers do,
      // so a run right after a cold start does not get the minimal one.
      await localSearchPath();
      await control?.beforeStart();
      // The caller still may: a default output directory not made yet is made for the run (§3 「碰磁盘的调用方」), then read where it is.
      await options.prepare?.(workspace.workspace_id);
      const cwd = realpathSync(workspace.canonical_path);
      const source = snapshot.project_root;
      if (source) {
        const path = relative(realpathSync(source), cwd);
        if (path === ".." || path.startsWith("../") || isAbsolute(path)) throw characterErrors.invalid("此角色包含项目范围内容，不能在其他项目执行");
      }
      control?.assert_current();
      // From here on nothing waits: the record, the bundle and the dispatch happen for the call that was just checked.
      const panelId = `character-${input.request_id}`, spawn = { panelId, attachOnly: true } as const;
      return runs(store => {
        const previous = store.byPanel(panelId);
        if (previous) {
          if (!sameRequest(previous, options, content, reference, input)) throw characterErrors.invalid("该执行请求已用于其他任务，请创建新请求");
          // A lost HTTP response can only reattach; it never reruns a completed task.
          return { run: previous.run, spawn };
        }
        const bundle = writeCharacterBundle(options.home, content);
        const { run } = store.start({ panel_id: panelId, title: content.title, reference, workspace_path: cwd, character_id: content.character_id,
          task: input.task, workspace_id: workspace.workspace_id, runtime_id: snapshot.runtime_id, bundle_path: bundle.path });
        try {
          options.spawn({ panelId, command: executable, args: characterNativeArgs(snapshot.runtime_id, cwd, bundle.prompt + "\n\n本次任务：\n" + input.task), cwd });
        } catch (error) {
          store.settle(run, "failed", `原生进程启动失败：${error instanceof Error ? error.message : String(error)}。修复后可明确创建新任务重试。`);
          throw error;
        }
        // A plugin's approved operation changing this folder right now is told, never refused: the person decides (batch 109-2 B4).
        const busy = folderBusyNotice(options.home, cwd);
        return { run: store.settle(run, "dispatched", "原生进程已派发。固定角色包读取指令已提供；实际加载与执行结果以终端为准。"), spawn, ...(busy ? { folder_busy: busy } : {}) };
      });
    },
  };
}
