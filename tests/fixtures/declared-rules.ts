import type { MolisWorkLocalHost } from "@molis-ai/molis-work-app-local-host";
import type { ActionProviderRegistration, JudgmentUse, JudgmentUseDefaultRule } from "@molis-ai/molis-work-contracts/platform/actions";
import { NO_JUDGE } from "./judgment-provider.js";

type FunctionsHostOptions = NonNullable<NonNullable<ConstructorParameters<typeof MolisWorkLocalHost>[0]>["functions"]>;

export const DECLARED_RULE_OPTIONS: FunctionsHostOptions = { provider: NO_JUDGE };

export const declaredRule = (function_key: string, overrides: Partial<JudgmentUseDefaultRule> = {}): JudgmentUseDefaultRule => ({
  function_key, name: "挑下一步", instructions: "看这条该显示哪个按钮。", subject_kinds: ["fixture_item"],
  options: [{ key: "fixture.first", description: "第一个" }, { key: "fixture.second", description: "第二个" }], ...overrides,
});

export const declaredUse = (use_id: string, default_rule?: JudgmentUseDefaultRule): JudgmentUse => ({
  use_id, title: "示例用途", description: "示例用途的说明", trigger: "示例事件", subject_kinds: ["fixture_item"],
  options: [{ key: "fixture.first", title: "第一个" }, { key: "fixture.second", title: "第二个" }],
  ...(default_rule ? { default_rule } : {}),
});

/** A provider for a plugin that judges in `uses`; its id is the plugin's. */
export const declaredRegistration = (provider_id: string, uses: readonly JudgmentUse[]): ActionProviderRegistration => ({
  provider: { provider_id, plugin_id: provider_id, title: "已安装的插件", kind: "plugin" }, definitions: [], handlers: [], judgment_uses: uses });
