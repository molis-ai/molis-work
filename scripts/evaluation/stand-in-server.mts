import { judgeAnswer, judgedIn, startStandInModelServer, type StandInAnswer, type StandInModelServer, type StandInRequest } from "@molis-ai/molis-work-service-evaluation/harness";
import type { ModelApiFormat } from "@molis-ai/molis-work-contracts/services/models";
import type { LocalWebCatalogRunner } from "@molis-ai/molis-work-app-local-host/testing";
import { withConnectorConnections } from "@molis-ai/molis-work-service-connectors";
import { MODEL_PROVIDER_TEMPLATES } from "@molis-ai/molis-work-service-models/testing";
import { runWithMolisWorkHome } from "@molis-ai/molis-work-storage";

export const DEFAULT_GEMINI_BASE_URL = "https://generativelanguage.googleapis.com/v1beta/openai";
export const DEFAULT_GEMINI_MODEL_ID = "gemini-2.5-flash";
export const DEFAULT_GEMINI_API_FORMAT: ModelApiFormat = "openai-chat-completions";
export const STAND_IN_DUMMY_TOKEN = "stand-in-eval-token-not-a-secret";

export type { StandInModelServer } from "@molis-ai/molis-work-service-evaluation/harness";

const REPLY = "评测摘要：本批补齐样本留存豁免清理与隔离回放能力，未知与失败严格区分。";

/** What is on no card, opened once where the round is told that there is something. */
const opensUnfiled = (request: StandInRequest): StandInAnswer | undefined => request.tools.includes("list-memories") && !request.tool_results.length
  && /memory-cards[^]*?unfiled\\*":true/u.test(JSON.stringify(request.body)) ? { calls: [{ name: "list-memories", input: { card_id: "unfiled" } }], usage: { input: 30, output: 12 } } : undefined;

/**
 * The shared stand-in model (`@molis-ai/molis-work-service-evaluation/harness`) with this suite's script: every round gets the one fixed summary
 * and the memories that are on no card, and the judge marks a point met when the text holds what the point asks to be mentioned.
 */
export async function startEvaluationStandInServer(): Promise<StandInModelServer> {
  return startStandInModelServer(request => {
    const asked = judgedIn(request);
    return asked ? judgeAnswer(asked, (point, text) => text.includes(point.statement.replace(/^提到/u, ""))) : opensUnfiled(request) ?? { text: REPLY, usage: { input: 48, output: 24 } };
  });
}

export interface IsolatedModelProviderInput {
  readonly home: string;
  readonly withCatalog: LocalWebCatalogRunner;
  readonly providerId: string;
  readonly displayName: string;
  readonly baseUrl: string;
  readonly apiFormat: ModelApiFormat;
  readonly modelId: string;
  readonly apiKey: string;
  /** The model's own output limit, as the settings page saves it. Left out, the platform assumes a small one, which a model that thinks can use up. */
  readonly maxOutputTokens?: number;
  /** The settings page's "on, as deep as the model finds fit". Left out, the model is told not to think where it can be told. */
  readonly thinking?: boolean;
}

export async function configureIsolatedModelProvider(input: IsolatedModelProviderInput): Promise<void> {
  const origin = new URL(input.baseUrl).origin, address = input.baseUrl.replace(/\/+$/u, "");
  // What the settings page fills in for this model at this address, such as that it thinks unless told not to.
  const known = MODEL_PROVIDER_TEMPLATES.find(one => one.base_url === address && one.api_format === input.apiFormat)?.models.find(model => model.model_id === input.modelId);
  await runWithMolisWorkHome(input.home, () =>
    input.withCatalog({ homeDirectory: input.home }, (catalog) => {
      const connection = withConnectorConnections(input.home, (store) => {
        const created = store.createToken({
          serviceId: "model-api",
          displayName: input.displayName,
          token: input.apiKey,
        });
        store.assertTarget(created.connection_id, "model-api", origin);
        return created;
      });
      if (!connection.credential_ref) {
        throw new Error("隔离 Home 未能为评测模型创建凭据引用");
      }
      catalog.models.upsert({
        provider_id: input.providerId,
        display_name: input.displayName,
        base_url: input.baseUrl,
        api_format: input.apiFormat,
        credential_ref: connection.credential_ref,
        enabled: true,
        ...(input.thinking ? { thinking: "adaptive" as const } : {}),
        models: [{ ...known, model_id: input.modelId, enabled: true, ...(input.maxOutputTokens ? { max_output_tokens: input.maxOutputTokens } : {}) }],
      });
    }),
  );
}
