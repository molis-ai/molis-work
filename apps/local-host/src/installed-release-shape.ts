import type { SandboxEffects, SandboxJson, SandboxPluginContract, SandboxSchema } from "@molis-ai/molis-work-contracts/platform/plugin-sandbox";
import type { BuildManifest } from "@molis-ai/molis-work-contracts/platform/plugin-builder";
import type { ActionExecutionPolicy } from "@molis-ai/molis-work-contracts/platform/actions";
import type { PluginComponentNode, PluginComponentPlan, PluginPresentation } from "@molis-ai/molis-work-design-system";
import type { SandboxUiContribution } from "@molis-ai/molis-work-plugin-sdk";
import type { PluginIconName } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { UiLocalePack } from "@molis-ai/molis-work-contracts/platform/ui";
import type { PluginConnectionsDeclaration } from "@molis-ai/molis-work-contracts/platform/plugin-connections";
import type { PluginPrivateStorage } from "@molis-ai/molis-work-contracts/platform/plugin";
import { SqlitePluginPrivateStorage } from "@molis-ai/molis-work-plugin-runtime";
import { BUILDER_PLUGIN_ID, builderManifest } from "@molis-ai/molis-work-plugin-studio";

/**
 * The shape of the old plugin studio's releases (the JSON-DSL studio removed in 113-5 K1), kept here only because the installed sandbox
 * package runtime (`installed-*.ts`, `sandbox-package*.ts`) still reads signed packages in this shape. Apart from test fixtures, nothing can
 * produce such a package any more. Except for the `model.generate` definition, all of it is deleted with `installed-*` in wave 3 (the X
 * line's single extension process, 113-5 ②), and no other code may start referring to it. The `model.generate` definition (input and
 * output, consent wording, execution, stand-in) is the one platform capability plugins call models through and is still needed inside
 * ExtensionHost after wave 3: the X line moves it into the platform model capability provider, into that action's own definition, and
 * keeps no separate table (`STUDIO_CAPABILITIES` does not stay) (coordinator and direction review 2026-12-02).
 * Moved unchanged, and only what the runtime still uses: the release types; the private-storage namespace it keeps approvals in (the
 * studio's `plugin-builder/storage.ts`); the `model.generate` capability it registers for installed plugins, with its stand-in (the
 * studio's `agent-capabilities.ts`); `inDesignOrder` and the frame query (`FRAME_QUERY`, `FRAME_PARAM`, `FRAME_VALUE`), which its page reads. No other function, check or renderer came.
 */

/** One browser acceptance case a release carried; the package runtime keeps them as declared. */
export interface BrowserAcceptance {
  id: string;
  description: string;
  steps: Array<
    | { action: 'page'; pageId: string }
    | { action: 'fill'; componentId: string; field: string; value: string | boolean }
    | { action: 'submit'; componentId: string }
    | { action: 'submitBlocked'; componentId: string; field: string; reason: 'valueMissing' }
    | { action: 'faultRead'; componentId: string }
    | { action: 'retry'; componentId: string }
    /** A record is chosen by its stable id or, since ids are made at run time, by text it shows. */
    | { action: 'select'; componentId: string; recordId?: string; text?: string }
    | { action: 'expect'; componentId: string; text: string }
    | { action: 'expectWord'; componentId: string; word: 'title' | 'description' | 'submitLabel' | 'emptyText' | 'requiredText' }
    | { action: 'expectAbsent'; componentId: string; text: string }
    | { action: 'expectValue'; componentId: string; field: string; value: string | boolean }
    /** The texts appear in this order within the component, e.g. the newest record first. */
    | { action: 'expectOrder'; componentId: string; texts: string[] }
    | { action: 'reload' }
  >;
}

/** What a release was designed as: its contract, its parts and how they are shown (`roleTemplates`, typed by deleted studio code, is left out). */
export interface AgentDesign {
  connections?: PluginConnectionsDeclaration;
  icon?: PluginIconName;
  /** The capability catalog version the design was made against (see the host). */
  catalog?: string;
  id: string;
  title: string;
  description: string;
  rationale: string;
  journey: string[];
  contract: SandboxPluginContract;
  parts: PluginComponentPlan[];
  localePacks?: readonly UiLocalePack[];
  acceptance: BrowserAcceptance[];
  presentation?: PluginPresentation;
  ui?: SandboxUiContribution;
  /** The pre-freeze UI decision and representative content; advisory context, not executable acceptance. */
  experience?: { summary: string; scenarios: Array<{ task: string; content: SandboxJson; expected: string }> };
}

/** A prompt a release declares (`export const prompts = [...]`); the Host registers it when the plugin is installed. */
export interface PluginPrompt { id: string; title: string; purpose: string; body: string }

/** One installable release: the design, its component tree, the bundle and what it may do. */
export interface AgentRelease {
  buildId: string; pluginId: string; version: number; design: AgentDesign; nodes: PluginComponentNode[];
  manifest: BuildManifest; directory: string; bundlePath: string; packagePath: string;
  permissions: SandboxEffects; publishedAt: string;
  /** Its declared prompts, registered with the Home when it is installed. */
  prompts: PluginPrompt[];
  /** Public distribution identity only. */
  distribution?: { runtime_scope: "project"; publisher_key_id: string };
}

/** The private-storage install id the installed runtime keeps its approvals under (moved unchanged from the old studio's storage). */
export const studioStorageInstallation = (projectId: string) => 'agent-studio:' + projectId;

/** The private-storage namespace the installed runtime keeps its approvals in (moved unchanged from the old studio's storage). */
export function studioStorage(db: ConstructorParameters<typeof SqlitePluginPrivateStorage>[0], projectId: string): PluginPrivateStorage {
  const context = { install_id: studioStorageInstallation(projectId), installation_generation: 'studio', provider_id: BUILDER_PLUGIN_ID, plugin_id: BUILDER_PLUGIN_ID, version: builderManifest.version, deployment: 'local' as const,
    grants: ['storage:private'], project_id: projectId, requireGrant() {} };
  return new SqlitePluginPrivateStorage(db).forPlugin(context, builderManifest);
}

/** The query a builder frame document is asked for with; without it the page is a direct visit and opens the workbench. Writers and readers use these. */
export const FRAME_PARAM = 'frame', FRAME_VALUE = 'workbench';
export const FRAME_QUERY = FRAME_PARAM + '=' + FRAME_VALUE;

/** Nodes follow the design's part order however they were placed: parts kept from the previous design are placed before new ones. */
export function inDesignOrder<T extends { id: string }>(design: { parts: readonly { id: string }[] } | null | undefined, nodes: readonly T[]): T[] {
  const order = (id: string) => design?.parts.findIndex(part => part.id === id) ?? 0;
  return [...nodes].sort((a, b) => order(a.id) - order(b.id));
}

/*
 * The plugin platform's own capabilities (the `plugin-platform` provider in the project's action catalog). Every capability has a fixed
 * stand-in: tests, contract examples, sandbox checks and interface acceptance use it, so they are repeatable and cost nothing.
 */
export interface StudioCapability {
  id: string;
  /** Short name shown with the plugin. */
  title: string;
  /** What the person approves at installation, in their words. */
  consent: string;
  /** For the designer and the code agent: what it does, its limits and its stand-in. */
  description: string;
  input: SandboxSchema;
  output: SandboxSchema;
  /** Deterministic answer used wherever the real capability must not run. */
  standIn(input: SandboxJson): SandboxJson;
  /** Provider-owned limits, also published in the unified action directory. */
  execution: ActionExecutionPolicy;
}

export const MODEL_STAND_IN_PREFIX = '［模型替身］';
const field = (value: SandboxJson, key: string) => value && typeof value === 'object' && !Array.isArray(value) ? value[key] : undefined;

export const STUDIO_CAPABILITIES: readonly StudioCapability[] = [
  {
    id: 'model.generate',
    title: '调用模型',
    consent: '用你配置的文字模型生成内容（费用计入你的模型服务）',
    description: '让用户配置的文字模型按一段已声明的要求（prompt）处理 input，返回 {"text": 模型的回答}。适合总结、出题、改写、提问引导。'
      + '一次调用通常几秒到几十秒；只有文字，没有工具、不能联网、看不到插件存储以外的数据。'
      + '给模型的要求先在调用它的操作文件里声明：export const prompts = [{ id: "summary", title: "要点提炼", purpose: "把笔记提炼成事后回看用的要点", body: "提炼出事后回看时最需要的结论、决定和待办……" }]（全部是字面量，id 在插件内唯一），'
      + '调用时写 sdk.capability.call("model.generate", { prompt: "summary", input })，prompt 是字面量 id；用户能在设置里看到并修改这些要求，所以不要在代码里拼接要求文字，也不要传 instructions。'
      + 'body 要写清楚模型只输出什么、什么格式，例如「只输出一个启发式问题，不要编号、不要解释、不要给答案」；不写清楚时模型常会给出多条、带编号和说明的长文。'
      + '需要结构化结果时在 body 里写清格式，并在代码里容错解析（解析失败时保留原文）。每次调用的变化部分都放进 input。'
      + '检查、示例和界面验收里由固定替身代答：text = "' + MODEL_STAND_IN_PREFIX + '" + input 的前 40 个字；用户试用和安装后才是真实模型。',
    input: { type: 'object', required: ['prompt', 'input'], properties: {
      prompt: { type: 'string', minLength: 1, maxLength: 40, description: '已声明的要求的 id（小写字母、数字、连字符）' },
      input: { type: 'string', maxLength: 40000, description: '要处理的内容' } } },
    output: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
    standIn: input => ({ text: MODEL_STAND_IN_PREFIX + String(field(input, 'input') ?? '').slice(0, 40) }),
    execution: { timeout_ms: 120_000, cost: 'metered', max_calls_per_minute: 20 },
  },
];

export const studioCapability = (id: string) => STUDIO_CAPABILITIES.find(item => item.id === id);
