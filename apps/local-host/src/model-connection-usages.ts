import type { ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import { t as uiText } from "@molis-ai/molis-work-plugin-sdk/ui";
import { defineConnectorUsagesAction, type ConnectorUsagesInput } from "@molis-ai/molis-work-contracts/services/connector-host";
import { modelCredentialMetadata, openConfiguredModels } from "./configured-models.js";
import { withConnectorConnections } from "./connectors/store.js";

export const modelConnectionUsages = defineConnectorUsagesAction("models.connection.usages", "模型配置使用的连接", ["connectors:management:read"], "home");
export function modelConnectionUsagesHandler(home: string): ActionHandlerBinding {
  return { ...modelConnectionUsages, handle: (_caller, value) => {
    const id = (value as ConnectorUsagesInput).connection_id;
    const connection = withConnectorConnections(home, store => store.get(id), true);
    if (!connection || connection.service_id !== "model-api") return { usages: [] };
    const catalog = openConfiguredModels(home);
    try {
      return { usages: (catalog?.store.list() ?? []).filter(provider => provider.credential_ref === connection.credential_ref).map(provider => {
        const models = provider.models.filter(model => model.enabled).map(model => model.display_name ?? model.model_id);
        return { usage_id: provider.provider_id, title: provider.display_name,
          detail: models.length ? uiText.text("workbench.model-connection-usages.models", { models: models.join(uiText.text("common.list.separator")) })
            : uiText.text("workbench.model-connection-usages.no-models"),
          enabled: provider.enabled && models.length > 0 && modelCredentialMetadata(home, provider).available, actions: [] };
      }) };
    } finally { catalog?.storage.close(); }
  } };
}
