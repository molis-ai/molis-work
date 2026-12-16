import type { PluginFixedVersionsClient } from "@molis-ai/molis-work-contracts/platform/plugin-fixed-versions";
import { definePublishedKind } from "@molis-ai/molis-work-plugin-sdk";
import type { CogniaStores } from "./store.js";
import { COGNIA_PLUGIN_ID, cogniaErrors, requireCognia, type SourceKind } from "./types.js";

const permissions = { read: ["cognia:read"], write: ["cognia:write"] };
const domain = definePublishedKind<{ title: string }>({
  ...permissions, kind: "cognia_domain", artifact_type_id: "cognia.domain", title: "知识域", title_text: { key: "cognia.domain.artifact" },
});
const source = definePublishedKind<{ title: string; kind: SourceKind }>({
  ...permissions, kind: "cognia_source", artifact_type_id: "cognia.source", title: "来源", title_text: { key: "cognia.source.artifact" },
});
const material = definePublishedKind<{ title: string; body: string; attachment?: { data: string; extension: string; mime: string } }>({
  ...permissions, kind: "cognia_material", artifact_type_id: "cognia.material", title: "资料", title_text: { key: "cognia.material.artifact" },
});
export const cogniaPublications = [domain, source, material];

export function publicationHandlers(fixed: PluginFixedVersionsClient, stores: CogniaStores) {
  return [
    ...domain.bind(fixed, {
      snapshot: id => stores.read(store => {
        const record = store.domains().find(item => item.id === id);
        requireCognia(record, "Domain not found", { key: "cognia.error.domain-not-found" }, cogniaErrors.not_found);
        return { title: record.name };
      }),
      preview: value => ({ media_type: "text/plain", text: value.title }),
      save: (value, caller, id) => stores.write(caller, store => {
        const saved = store.createDomain(value.title, id);
        return { surface: COGNIA_PLUGIN_ID, id, title: saved.name };
      }),
    }),
    ...source.bind(fixed, {
      snapshot: id => stores.read(store => {
        const record = store.userSource(id);
        return { title: record.name, kind: record.kind };
      }),
      preview: value => ({ media_type: "text/plain", text: value.title + "\n" + value.kind }),
      save: (value, caller, id) => stores.write(caller, store => {
        const saved = store.copySource(id, value.title, value.kind);
        return { surface: COGNIA_PLUGIN_ID, id, title: saved.name };
      }),
    }),
    ...material.bind(fixed, {
      snapshot: id => stores.read(store => {
        const { title, body, role, mime, path } = store.read(id);
        if (role !== "attachment") return { title, body };
        const data = store.download(id).bytes.toString("base64");
        return { title, body, attachment: { data, extension: path.slice(path.lastIndexOf(".")), mime } };
      }),
      preview: ({ body, attachment }) => attachment
        ? { media_type: attachment.mime, bytes: Buffer.from(attachment.data, "base64") }
        : { media_type: "text/markdown", text: body },
      save: ({ title, body, attachment }, caller, id) => stores.write(caller, store => {
        const saved = store.createMaterial({ title, body }, id, attachment);
        return { surface: COGNIA_PLUGIN_ID, id, title: saved.title };
      }),
    }),
  ];
}
