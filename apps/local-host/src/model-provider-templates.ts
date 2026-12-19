import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { ImageModelTemplate, ModelApiFormat, ModelRecord } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ModelTemplateChoice } from "@molis-ai/molis-work-app-workbench";

/**
 * The providers the model settings page offers as one click. The Host owns this list because it is model-settings
 * content, not a contract: it changes when a vendor renames a model or moves an endpoint, and a vendor fix should not
 * be a change to a public package. The page is given only what it draws (`modelTemplateChoices`); it never sees an
 * address, and it has no catalog of its own.
 */

/**
 * A provider the first-time setup offers as one click.
 *
 * A template is only a starting form: the name, the address, the format and, where the provider has a model name that
 * stays put, that model. It holds no key and nothing about the user; saving still goes through the same check as a
 * form filled in by hand, so a wrong address or a model name that has moved is told at save, not at the first Run.
 */
interface ModelProviderTemplate {
  /** Lower-case key used in the settings address (`?template=`). Not a provider id: saving mints a fresh one. */
  template_id: string;
  /** The brand or the default title placed in the editable name field. */
  display_name: string;
  /** A platform label for template names that vary with the language. */
  display_name_key?: string;
  base_url: string;
  api_format: ModelApiFormat;
  /**
   * Models whose names the provider keeps stable (aliases), each with the window its documentation promises; the person can change
   * it. Empty when we cannot promise a name: the person types it.
   */
  models: readonly (Required<Pick<ModelRecord, "model_id" | "context_tokens">> & Pick<ModelRecord, "price">)[];
  /** Where the person gets a key: the console and its section, as a stable interface key (no link to follow blind). */
  key_hint: string;
  /** The image model this service offers as a starting choice. Omitted base_url uses the service address. */
  image?: Pick<ImageModelTemplate, "model" | "sizes" | "api_format"> & { base_url?: string };
  /** `none`: a model served on this machine, reached without a key (D-30). Absent: the provider needs a key. */
  auth_mode?: "none";
}

/**
 * MiniMax's Anthropic-compatible base address, mainland China. The one place that writes it: the MiniMax template below
 * and the development-only `MINIMAX_API_KEY` default (`host-complete-text.ts`) both read it, so the product has a single
 * "China default" for MiniMax. MiniMax's documentation moved to platform.minimax.cn (platform.minimaxi.com redirects
 * there) and its Anthropic-compatible page sets `ANTHROPIC_BASE_URL=https://api.minimax.cn/anthropic` (2026-10-10).
 */
export const MINIMAX_ANTHROPIC_BASE_URL = "https://api.minimax.cn/anthropic";

// R8: provider catalog data. Gemini serves its OpenAI-compatible interface under this API root.
const GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta";

const DISPLAY_NAME: Readonly<Record<string, string>> = {
  qwen: "workbench.model-provider-template.qwen-name",
  kimi: "workbench.model-provider-template.kimi-name",
  glm: "workbench.model-provider-template.glm-name",
  "anthropic-compatible": "workbench.model-provider-template.anthropic-compatible-name",
  "openai-compatible": "workbench.model-provider-template.openai-compatible-name",
};
const KEY_HINT: Readonly<Record<string, string>> = {
  anthropic: "workbench.model-provider-template.anthropic-key",
  openai: "workbench.model-provider-template.openai-key",
  deepseek: "workbench.model-provider-template.deepseek-key",
  minimax: "workbench.model-provider-template.minimax-key",
  qwen: "workbench.model-provider-template.qwen-key",
  kimi: "workbench.model-provider-template.kimi-key",
  glm: "workbench.model-provider-template.glm-key",
  openrouter: "workbench.model-provider-template.openrouter-key",
  gemini: "workbench.model-provider-template.gemini-key",
  ollama: "workbench.model-provider-template.local-no-key",
  "lm-studio": "workbench.model-provider-template.local-no-key",
};
const ANY_CONSOLE = "workbench.settings-models.find-api-key-services-console";

/**
 * The common providers, one entry per address, plus one blank form for each request shape the product speaks.
 * Anthropic-compatible and OpenAI-compatible are exactly the two shapes Prologue's adapters carry.
 *
 * Every address, format and prefilled model name below was read off the provider's own public documentation
 * (2026-10-09, again 2026-10-10), with the mainland-China endpoint where the provider has one. A model name is
 * prefilled only where the documentation lists it as current; a provider's retired names (DeepSeek's `deepseek-chat`)
 * are not, and neither is a name the documentation only uses as an example or a family (Qwen's `qwen-plus`: its current
 * list is the versioned names). Checked again whenever a template changes, because a name that moved is told to the
 * person at save, not to us.
 *
 * Qwen's address is the shared one that the documentation says still works. It now recommends a per-workspace address
 * (`https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`) that needs an id only the person has, so a
 * template cannot fill it; they can paste it over the Base URL. International addresses differ per provider (and a key
 * only works in its own region), so they are not offered here: the person types them.
 */
export const MODEL_PROVIDER_TEMPLATES: readonly ModelProviderTemplate[] = [
  { template_id: "anthropic", display_name: "Anthropic", base_url: "https://api.anthropic.com", api_format: "anthropic-messages", models: [],
    key_hint: KEY_HINT.anthropic! },
  // R8: provider catalog data, including the image model and its accepted sizes.
  { template_id: "openai", display_name: "OpenAI", base_url: "https://api.openai.com/v1", api_format: "openai-chat-completions", models: [],
    image: { api_format: "openai-images", model: "gpt-image-1.5", sizes: ["1024x1024", "1536x1024", "1024x1536", "auto"] },
    key_hint: KEY_HINT.openai! },
  // Editable defaults only, checked 2026-12-19. DeepSeek off-peak (peak is double), MiniMax standard up to 512K.
  // https://api-docs.deepseek.com/zh-cn/quick_start/pricing/ · https://platform.minimax.cn/docs/pricing/overview
  { template_id: "deepseek", display_name: "DeepSeek", base_url: "https://api.deepseek.com", api_format: "openai-chat-completions", models: [{ model_id: "deepseek-flash", context_tokens: 1_000_000,
      price: { currency: "CNY", input: 1, output: 4, cache_read: 0.02 } }],
    key_hint: KEY_HINT.deepseek! },
  // R8 (provider catalog): the settings form and the dev/test environment share MiniMax’s endpoint, protocol and model.
  // MiniMax states up to 1M for M3 and guarantees 512K (minimax.io/models/text/m3, 2026-12-12).
  { template_id: "minimax", display_name: "MiniMax", base_url: MINIMAX_ANTHROPIC_BASE_URL, api_format: "anthropic-messages", models: [{ model_id: "MiniMax-M3", context_tokens: 512_000,
      price: { currency: "CNY", input: 2.1, output: 8.4, cache_read: 0.42 } }],
    key_hint: KEY_HINT.minimax! },
  { template_id: "qwen", display_name: "通义千问（阿里云）", display_name_key: DISPLAY_NAME.qwen, base_url: "https://dashscope.aliyuncs.com/compatible-mode/v1", api_format: "openai-chat-completions", models: [],
    key_hint: KEY_HINT.qwen! },
  { template_id: "kimi", display_name: "Kimi（月之暗面）", display_name_key: DISPLAY_NAME.kimi, base_url: "https://api.moonshot.cn/v1", api_format: "openai-chat-completions", models: [],
    key_hint: KEY_HINT.kimi! },
  { template_id: "glm", display_name: "GLM（智谱）", display_name_key: DISPLAY_NAME.glm, base_url: "https://open.bigmodel.cn/api/paas/v4", api_format: "openai-chat-completions", models: [],
    key_hint: KEY_HINT.glm! },
  { template_id: "openrouter", display_name: "OpenRouter", base_url: "https://openrouter.ai/api/v1", api_format: "openai-chat-completions", models: [],
    key_hint: KEY_HINT.openrouter! },
  // R8: provider catalog data. Image generation uses the native Gemini endpoint and accepts aspect ratios.
  { template_id: "gemini", display_name: "Gemini", base_url: `${GEMINI_BASE_URL}/openai`, api_format: "openai-chat-completions", models: [],
    image: { api_format: "gemini-images", base_url: GEMINI_BASE_URL, model: "gemini-3.1-flash-image",
      sizes: ["1:1", "3:2", "2:3", "4:3", "3:4", "16:9", "9:16", "21:9"] },
    key_hint: KEY_HINT.gemini! },
  // Models served on this machine, at each app's default port, reached without a key (BLIND-18). A model on another machine of the
  // local network is not reached without a key in this batch (user, 2026-12-01): the person types that address and its key.
  { template_id: "ollama", display_name: "Ollama", base_url: "http://127.0.0.1:11434/v1", api_format: "openai-chat-completions", models: [],
    key_hint: KEY_HINT.ollama!, auth_mode: "none" },
  { template_id: "lm-studio", display_name: "LM Studio", base_url: "http://127.0.0.1:1234/v1", api_format: "openai-chat-completions", models: [],
    key_hint: KEY_HINT["lm-studio"]!, auth_mode: "none" },
  { template_id: "anthropic-compatible", display_name: "Anthropic 兼容", display_name_key: DISPLAY_NAME["anthropic-compatible"], base_url: "", api_format: "anthropic-messages", models: [], key_hint: ANY_CONSOLE },
  { template_id: "openai-compatible", display_name: "OpenAI 兼容", display_name_key: DISPLAY_NAME["openai-compatible"], base_url: "", api_format: "openai-chat-completions", models: [], key_hint: ANY_CONSOLE },
];

/**
 * Where to get a key for the provider the settings page shows: its template's console, by the template a draft started from or by
 * the address a saved provider has. A provider at an address no template has is told to look in its own service's console.
 */
export function modelKeyHint(baseUrl: string, templateId?: string | null): string {
  const template = templateAt(baseUrl, templateId);
  return template && KEY_HINT[template.template_id] ? uiText.text(KEY_HINT[template.template_id]!) : uiText.text(ANY_CONSOLE);
}

/** Whether the address is the one a template fills in, so the page may say the template filled it (and not of a custom one). */
export function modelAddressFromTemplate(baseUrl: string, templateId?: string | null): boolean {
  const template = templateAt(baseUrl, templateId);
  return template !== undefined && template.base_url !== "" && template.base_url === addressOf(baseUrl);
}

const addressOf = (baseUrl: string): string => baseUrl.trim().replace(/\/+$/u, "");

/** A saved connection may have been renamed or redirected. Only a known endpoint earns the vendor mark. */
export function modelTemplateIdForAddress(baseUrl: string): string | undefined {
  return baseUrl ? templateAt(baseUrl)?.template_id : undefined;
}

function templateAt(baseUrl: string, templateId?: string | null): ModelProviderTemplate | undefined {
  const address = addressOf(baseUrl);
  return modelProviderTemplate(templateId) ?? MODEL_PROVIDER_TEMPLATES.find((one) => one.base_url !== "" && one.base_url === address);
}

/** The template an address names, or null for anything else (an unknown id opens the blank form). */
export function modelProviderTemplate(templateId: string | null | undefined): ModelProviderTemplate | null {
  return MODEL_PROVIDER_TEMPLATES.find((template) => template.template_id === templateId) ?? null;
}

/** The translated suggestion is resolved only when the person sees the template, before they can edit it. */
export function modelTemplateName(template: ModelProviderTemplate): string {
  return template.display_name_key ? uiText.text(DISPLAY_NAME[template.template_id]!) : template.display_name;
}

/** What the settings page is given: the name to draw and what the template fills in, never an address or a model name. */
export function modelTemplateChoices(): readonly ModelTemplateChoice[] {
  return MODEL_PROVIDER_TEMPLATES.map((template) => ({
    template_id: template.template_id,
    display_name: modelTemplateName(template),
    fills_base_url: template.base_url !== "",
    fills_model: template.models.length > 0,
    ...(template.auth_mode === "none" ? { no_key: true as const } : {}),
  }));
}

/** Image choices in provider catalog order, including only the public fields the plugin's form uses. */
export function imageModelTemplates(): readonly ImageModelTemplate[] {
  return MODEL_PROVIDER_TEMPLATES.flatMap(({ template_id, display_name, base_url, image }) => image
    ? [{ template_id, display_name, base_url: image.base_url ?? base_url, api_format: image.api_format, model: image.model, sizes: [...image.sizes] }]
    : []);
}
