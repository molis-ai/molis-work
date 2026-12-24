import { isActionError, workflowStartPage } from "@molis-ai/molis-work-plugin-sdk";
import { createHash } from "node:crypto";
import { ActionError, bindWorkflowContentHandlers, defineWorkflowContentActions } from "@molis-ai/molis-work-contracts/platform/actions";
import type { ActionDefinition, ActionExecutionContext, BoundActionClient, WorkflowPicture } from "@molis-ai/molis-work-contracts/platform/actions";
import { PAGES_PLUGIN_ID } from "./contract.js";
import type { PagesRecord } from "./contract.js";
import { PAGES_SUBJECT_KIND, pagesActions } from "./actions.js";
import { nodeFromUnknown, pagesNodeJSON } from "./schema.js";
import { nodesToMarkdown } from "./markdown.js";
import { blocksFromMarkdown } from "./written-markdown.js";
import { dataPicture, isPictureRef } from "./picture-refs.js";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { readPagesText as localized, safePagesImageSrc } from "./schema-attrs.js";

const content = defineWorkflowContentActions({ id: "pages", title: "Pages", icon: "note", create: { title: "文档", title_text: { key: "pages.create.kind-title" } }, subject_kind: PAGES_SUBJECT_KIND, pictures: true,
  read_permissions: ["pages:read"], write_permissions: ["pages:write"] });
// The nested business write reports the documents it actually committed, including on partial handoffs.
export const pagesContentActions = { ...content, receive: { ...content.receive, action: { ...content.receive.action, invalidates: [] } },
  create: { ...content.create!, action: { ...content.create!.action, invalidates: [] } } };

/** The content protocol translates to the same business actions as HTTP and MCP. */
export function createPagesContentHandlers(actions: BoundActionClient) {
  const invoke = async <I, O>(definition: ActionDefinition<I, O>, input: I, caller: ActionExecutionContext): Promise<O> => {
    // The exact provider, as the person's grant names it: a reference without one never matches an MCP client's grant.
    const authority = caller.retainAuthority?.([{ capability_id: definition.capability_id, provider_id: PAGES_PLUGIN_ID }]);
    if (!authority) throw new ActionError("actions.unredeemed", "Content handoff authority check is unavailable", { text_key: "common.error.unavailable" });
    await authority();
    return actions.invoke(definition, input, { ...caller,
      beforeEffect: async () => { await caller.beforeEffect(); await authority(); },
      assert_authority_current: () => { caller.assert_authority_current?.(); authority.assertCurrent(); },
    });
  };
  const ref = (page: { id: string; title: string }) => ({ subject: { kind: PAGES_SUBJECT_KIND, id: page.id }, title: page.title });
  return bindWorkflowContentHandlers(pagesContentActions, {
    list: async (request, caller) => {
      const items = [];
      let cursor: string | null = null;
      do {
        const page: Page<PagesRecord> = await invoke(pagesActions.list, { cursor }, caller);
        for (const doc of page.items) items.push({ item_id: doc.id, title: doc.title, caption: "Pages", at: doc.updated_at });
        cursor = page.next_cursor;
      } while (cursor !== null);
      return workflowStartPage(items, request, 100, caller);
    },
    read: async ({ item_id }, caller) => {
      const { document: page } = await invoke(pagesActions.get, { id: item_id }, caller);
      const nodes: Array<Parameters<typeof nodesToMarkdown>[0][number]> = [];
      nodeFromUnknown(page.body).forEach(node => { nodes.push(node); });
      return { title: page.title, body: nodesToMarkdown(nodes).trim(), source: "Pages" };
    },
    pictures: async ({ item_id }, caller) => {
      const { document: page } = await invoke(pagesActions.get, { id: item_id }, caller), pictures: WorkflowPicture[] = [];
      let linked = 0;
      const shown: Array<{ readonly src: string; readonly alt: string }> = [];
      nodeFromUnknown(page.body).descendants(node => {
        const src = node.type.name === "image" ? safePagesImageSrc(node.attrs.src) : "";
        if (src) shown.push({ src, alt: String(node.attrs.alt ?? "") });
      });
      for (const { src, alt } of shown) {
        let held: { readonly media_type: string; readonly base64: string } | null;
        if (isPictureRef(src)) {
          try { held = await invoke(pagesActions.picture, { src }, caller); }
          catch (error) {
            if (!isActionError(error, "pages.not_found")) throw error;
            held = null;
          }
        } else {
          held = dataPicture(src);
        }
        if (held) pictures.push({ alt, media_type: held.media_type, data: held.base64 });
        else linked += 1;
      }
      return { title: page.title, pictures, linked };
    },
    create: async ({ title, request_id }, caller) => ref((await invoke(pagesActions.create, { title, ...(request_id ? { request_id } : {}) }, caller)).document),
    receive: async (input, caller) => {
      const source = input.url && !input.body.includes(input.url)
        ? `\n${input.source
          ? localized("pages.content.source-named", "Source: {source} {url}", { source: input.source, url: input.url })
          : localized("pages.content.source-url", "Source: {url}", { url: input.url })}`
        : "";
      const markdown = [input.body, source].filter(Boolean).join("\n");
      const blocks = blocksFromMarkdown(markdown);
      const body = { type: "doc" as const, content: blocks ? blocks.map(pagesNodeJSON)
        : markdown.split(/\n\n+/).map(text => ({ type: "paragraph", content: [{ type: "text", text }] })) };
      // One delivery is one document: a retried handoff returns the original page and keeps later edits.
      const documents = [{ title: input.title.trim(), body }];
      const request_hash = createHash("sha256").update(JSON.stringify(documents)).digest("hex");
      const imported = await invoke(pagesActions.importDocuments, { request_id: input.request_id, request_hash, documents }, caller);
      return ref(imported.documents[0]!);
    },
  });
}
