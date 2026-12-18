import { asRecord, bearer, text } from "../../http.js";
import { catalogFallback } from "../../fallback-text.js";
import { item, mapList, get, spec } from "../../catalog-entry.js";

export default spec("huggingface", "Hugging Face", "code", { key: "huggingface.connection.summary" }, { key: "huggingface.connection.inbound" }, {
  token_label: { key: "huggingface.connection.token-label" },
  token_placeholder: "hf_…",
  auth_help: { key: "huggingface.connection.auth-help" },
  permission_host: "huggingface.co",
  identity: {
    request: (ctx) => get("https://huggingface.co/api/whoami-v2", bearer(ctx)),
    read: (json, ctx) => {
      const name = text(asRecord(json)?.name);
      if (name) ctx.extra.name = name;
      return name;
    },
  },
  feed: {
    request: (ctx) => get(`https://huggingface.co/api/models?author=${encodeURIComponent(ctx.extra.name || "")}&limit=20`, bearer(ctx)),
    read: (json, ctx) => mapList(json, "huggingface", (row) => item({
      externalId: `hf-${text(row.id, row.modelId)}`,
      title: text(row.id, row.modelId) || catalogFallback("catalog.fallback.huggingface-model", undefined, ctx.locale),
      url: text(row.id) ? `https://huggingface.co/${text(row.id)}` : undefined,
      occurredAt: text(row.lastModified),
    })),
  },
});
