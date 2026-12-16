import type { AssistantPluginMessage } from "@molis-ai/molis-work-contracts/services/assistant";
import type { PageMessage } from "./page-messages.js";
import type { Api } from "./types.js";
import type { createWorks } from "./works.js";

interface Options {
  api: Api;
  listing: ReturnType<typeof createWorks>;
  switchTo: (id: string | null) => Promise<void>;
  setPanel: (open: boolean) => void;
  showError: (error: unknown) => void;
}

export function createThreadReply({ api, listing, switchTo, setPanel, showError }: Options) {

  const tidyThread = (raw: AssistantPluginMessage["thread"]) => raw && typeof raw === "object" && typeof raw.thread_id === "string" && raw.thread_id && raw.thread_id.length <= 160
    && typeof raw.message_id === "string" && raw.message_id && raw.message_id.length <= 160
    && (raw.draft === undefined || raw.draft && typeof raw.draft.text === "string"
      && typeof raw.draft.revision === "string" && raw.draft.revision && raw.draft.revision.length <= 160)
    ? { thread_id: raw.thread_id, message_id: raw.message_id, draft: raw.draft && { text: raw.draft.text, revision: raw.draft.revision } } : null;
  const replyToThread = async (message: PageMessage) => {
    try {
      const status = await api<{ work_id?: string }>("/threads/start", "POST", { target: { provider_id: message.source.plugin_id, subject_kind: message.object!.kind, subject_id: message.object!.id,
        thread_id: message.thread!.thread_id }, message_id: message.thread!.message_id, draft: message.thread!.draft });
      await listing.loadWorks(true);
      if (status && status.work_id) await switchTo(status.work_id);
      setPanel(true);
    } catch (error) { setPanel(true); showError(error); }
  };

  return { tidyThread, replyToThread };
}
