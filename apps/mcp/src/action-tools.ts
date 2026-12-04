import { createHash } from "node:crypto";
import { ActionError, type ActionCallContext, type ActionClient, type ActionReference,
  type ActionSchema, type ActionView } from "@molis-ai/molis-work-contracts/platform/actions";
import type { McpProtocolPorts, McpToolDefinition } from "./protocol.js";
import { formatMcpToolError } from "./tool-error.js";

/** Stable public names; neither install identity nor catalog order changes them. */
export function actionMcpToolName(reference: ActionReference): string {
  const raw = `${reference.capability_id}__v${reference.version}`;
  if (/^[a-zA-Z0-9_.-]{1,128}$/u.test(raw)) return raw;
  const suffix = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  return `${raw.replace(/[^a-zA-Z0-9_.-]/gu, "_").slice(0, 110)}_${suffix}`;
}

/** Every action tool carries this prefix; the platform's own tools (`molis_work_v1_context_*`, `molis_work_v1_project_delete`) do not. */
export const MOLIS_WORK_ACTION_TOOL_PREFIX = "molis_work_v1_action_";

/** The tool name an MCP client sees for an action: `molis_work_v1_action_<capability_id>__v<version>` (docs/mcp.md). */
export function molisWorkActionToolName(reference: ActionReference): string {
  return actionMcpToolName({ ...reference, capability_id: `${MOLIS_WORK_ACTION_TOOL_PREFIX}${reference.capability_id}` });
}

/** The same action named with its provider first (`<provider_id>.<capability_id>`), through the same sanitising and hashing as any name. */
function providerQualified(reference: ActionReference & { readonly provider?: { readonly provider_id: string } }): ActionReference {
  const providerId = reference.provider_id ?? reference.provider?.provider_id ?? "";
  return { capability_id: `${providerId}.${reference.capability_id}`, version: reference.version, provider_id: providerId };
}

/** One action's tool: its name, and whether that name had to carry its provider because another action or a platform tool has the plain one. */
export interface ActionMcpToolName<V extends ActionView = ActionView> {
  readonly view: V;
  readonly qualified: boolean;
}

/**
 * Names every action's tool once (batch 113 W1-f): an action keeps its plain name (`toolName`) unless another listed action or a
 * `reserved` name (the platform's own tools) has it too; then each action of that name is named with its provider. Two providers'
 * same-named actions are two tools, so listing never fails on a collision and no order picks a winner. Only a custom naming
 * function that names two providers' tools alike even so leaves that name out, rather than giving it to one of them.
 */
export function actionMcpToolNames<V extends ActionView>(views: readonly V[], toolName: (reference: ActionReference) => string = actionMcpToolName,
  reserved: ReadonlySet<string> = new Set()): Map<string, ActionMcpToolName<V>> {
  const qualified = new Set<V>();
  for (;;) {
    const named = new Map<string, V[]>();
    for (const view of views) {
      const name = qualified.has(view) ? toolName(providerQualified(view)) : toolName(view);
      const bucket = named.get(name);
      if (bucket) bucket.push(view); else named.set(name, [view]);
    }
    const clashing = [...named].flatMap(([name, group]) => group.length > 1 || reserved.has(name) ? group : []).filter(view => !qualified.has(view));
    if (!clashing.length) return new Map([...named].flatMap(([name, group]) => group.length === 1 && !reserved.has(name)
      ? [[name, { view: group[0]!, qualified: qualified.has(group[0]!) }] as const] : []));
    for (const view of clashing) qualified.add(view);
  }
}

function objectSchema(schema: ActionSchema | undefined): boolean { return schema?.type === "object"; }

/** Nested resource identity preserves local $refs when a scalar/array needs an MCP object envelope. */
function envelope(schema: ActionSchema, field: string, action: ActionReference): Record<string, unknown> {
  return { ...(schema.$schema ? { $schema: schema.$schema } : {}), type: "object", properties: {
    [field]: { $id: `urn:molis:action:${encodeURIComponent(action.capability_id)}:${action.version}:${field}`, ...structuredClone(schema) },
  }, required: [field] };
}

/**
 * One action as an MCP tool. A tool whose name carries its provider (`actionMcpToolNames`) says which provider it is in its description,
 * so a client choosing between two same-named tools reads whose each one is.
 */
export function actionMcpToolDefinition(view: ActionView, name = actionMcpToolName(view), named?: { readonly qualified: boolean; readonly locale?: string }): McpToolDefinition {
  const metadata = view.action;
  const description = named?.qualified ? `${metadata.description}\n\n${providerNote(named.locale, view.provider.title)}` : metadata.description;
  return { name, description,
    inputSchema: objectSchema(metadata.input_schema) ? structuredClone(metadata.input_schema) : envelope(metadata.input_schema, "input", view),
    ...(metadata.output_schema ? { outputSchema: objectSchema(metadata.output_schema)
      ? structuredClone(metadata.output_schema) : envelope(metadata.output_schema, "result", view) } : {}),
  };
}

function mcpLanguage(locale: string | undefined): "zh" | "en" | "ja" {
  const base = locale?.trim().toLowerCase().split("-")[0];
  if (!base || base === "zh") return "zh";
  if (base === "ja") return "ja";
  return "en";
}

function providerNote(locale: string | undefined, title: string): string {
  const lang = mcpLanguage(locale);
  return lang === "zh" ? `提供方：${title}` : lang === "ja" ? `提供元：${title}` : `Provider: ${title}`;
}

function mcpUnavailableError(locale: string | undefined): ActionError {
  const lang = mcpLanguage(locale);
  const message = lang === "zh"
    ? "这项能力未授权、已停用或当前不可用，请刷新能力列表。"
    : lang === "ja"
      ? "この機能は未許可、無効、または現在利用できません。ツール一覧を更新してからもう一度お試しください。"
      : "This capability isn’t authorized, enabled, or available right now. Refresh the tool list and try again.";
  return new ActionError("actions.mcp_unavailable", message, { kind: "unavailable" });
}

function mcpInputFieldError(locale: string | undefined): ActionError {
  const lang = mcpLanguage(locale);
  const message = lang === "zh"
    ? "这项能力的参数需要放在 input 字段中。"
    : lang === "ja"
      ? "この機能の引数は input フィールド内に指定してください。"
      : "Arguments for this capability must be passed inside the input field.";
  return new ActionError("actions.input_invalid", message, { kind: "invalid" });
}

/** Context is bound by the authenticated transport. Model arguments and _meta confer no authority. */
export function createActionMcpPorts(options: {
  service: ActionClient;
  context(): ActionCallContext;
  serverInfo: McpProtocolPorts["serverInfo"];
  toolName?(action: ActionReference): string;
  /**
   * The action a name stood for in the catalog the server listed for this connection: a call looks up that one action, by its
   * provider, instead of the whole directory when the tool-naming rule is injective (`actionMcpToolName` or `molisWorkActionToolName`).
   * The lookup judges live visibility for this call's caller; an unknown name or a custom naming function falls back to the whole directory.
   */
  known?(name: string): ActionReference | undefined;
}): McpProtocolPorts {
  const context = (): ActionCallContext => ({ ...options.context(), audience: "mcp" });
  const toolName = options.toolName ?? actionMcpToolName;
  const injectiveToolName = toolName === actionMcpToolName || toolName === molisWorkActionToolName;
  const catalog = async (caller: ActionCallContext) => actionMcpToolNames(await options.service.discover(caller), toolName);
  const one = async (caller: ActionCallContext, name: string) => {
    const reference = options.known?.(name);
    if (reference?.provider_id && injectiveToolName && options.service.discoverOne
      && (toolName(reference) === name || toolName(providerQualified(reference)) === name)) {
      const view = await options.service.discoverOne(caller, { capability_id: reference.capability_id, version: reference.version, provider_id: reference.provider_id });
      return view?.provider.provider_id === reference.provider_id ? view : undefined;
    }
    return (await catalog(caller)).get(name)?.view;
  };
  return {
    serverInfo: options.serverInfo,
    get tools() {
      const caller = context();
      return catalog(caller).then(entries => [...entries].filter(([, named]) => named.view.availability.available)
        .map(([name, named]) => actionMcpToolDefinition(named.view, name, { qualified: named.qualified, locale: caller.locale })));
    },
    async callTool(name, arguments_) {
      const caller = context();
      const view = await one(caller, name);
      if (!view) throw mcpUnavailableError(caller.locale);
      const wrapped = !objectSchema(view.action.input_schema);
      if (wrapped && (!Object.hasOwn(arguments_, "input") || Object.keys(arguments_).some(key => key !== "input"))) {
        throw mcpInputFieldError(caller.locale);
      }
      // The listed tool's own provider: a same-named action of another provider is a different tool.
      const reference = { capability_id: view.capability_id, version: view.version, provider_id: view.provider.provider_id };
      const result = await options.service.invoke(caller, reference, wrapped ? arguments_.input : arguments_);
      const structuredContent = objectSchema(view.action.output_schema)
        ? result as Record<string, unknown> : { result: result ?? null };
      return { content: [{ type: "text", text: JSON.stringify(structuredContent) }], structuredContent, isError: false };
    },
    formatToolError: formatMcpToolError,
  };
}
