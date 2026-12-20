import type { PluginContextReader } from "@molis-ai/molis-work-contracts/platform/plugin-context";
import type { AssistantContextSnapshot, AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import { pageInOrder } from "@molis-ai/molis-work-plugin-sdk";
import { currentRoundPageContext, isExternalSessionMaterial, isMaterialExcerpt } from "./assistant-external-sessions.js";
import { acceptanceSubjectOf } from "./assistant-line-actions.js";
import type { StoredWork } from "./assistant-store.js";

/** What the person sent with a turn. */
export interface SentWithTurn { readonly materials: readonly AssistantMaterial[]; readonly context: AssistantContextSnapshot | null }

const MATERIAL_PAGE = 20;

/**
 * What the Assistant alone knows of a turn (`plugin-context.ts`): the work, and what its page and the person sent with it. The Agent host
 * answers for the rest. What the page added by itself (an unsaved draft of the open object) is not something the person brought in. An imported
 * session's own text stays out, as it does everywhere else (`assistant-external-sessions.ts`).
 */
export function assistantTurnContext(work: StoredWork, { materials, context }: SentWithTurn): PluginContextReader {
  const seen = currentRoundPageContext(context) ?? null, brought = materials.filter(item => item.explicit && !isExternalSessionMaterial(item));
  const isFile = ({ kind }: AssistantMaterial) => kind === "file" || kind === "image";
  // A Skill, a role or a capability the person named is how the turn works, not something to read.
  const isMaterial = ({ kind }: AssistantMaterial) => kind === "object" || kind === "text" || kind === "selection";
  // A round read back later keeps a file's reference, not its text (`assistant-store.ts`): then it is a part that says so, not a file without any.
  const broughtIn = (item: AssistantMaterial) => ({ id: item.material_id, title: item.title, text: item.text ?? null,
    truncated: isMaterialExcerpt(item) || item.text === undefined && item.kind !== "image" });
  return {
    work: () => {
      const { provider_id, subject } = acceptanceSubjectOf(work);
      return { title: work.title, subject: { provider_id, kind: subject.kind, id: subject.id } };
    },
    page: () => seen && { url: null, title: seen.source.title ?? seen.source.surface, provenance: "client_reported" },
    selection: () => seen?.selection ? { text: seen.selection.text, truncated: seen.selection.truncated === true, unsaved: seen.unsaved === true } : null,
    object: () => {
      const { object, landing } = seen ?? {};
      return object ? { kind: object.kind, id: object.id, title: object.title ?? null, unsaved: seen!.unsaved === true,
        cursor: landing ? { position: landing.position, heading_path: landing.heading_path ?? [], before: landing.before ?? "", after: landing.after ?? "" } : null } : null;
    },
    files: (page, reader) => pageInOrder(brought.filter(isFile).map(item => ({ ...broughtIn(item), media_type: item.image?.media_type ?? null })), page, MATERIAL_PAGE, reader, ["context.files", work.work_id]),
    materials: (page, reader) => pageInOrder(brought.filter(isMaterial).map(item => ({ ...broughtIn(item), subject: item.object ? { kind: item.object.kind, id: item.object.id } : null })), page, MATERIAL_PAGE, reader, ["context.materials", work.work_id]),
    ...(work.delegated_by ? { plan: () => ({ title: null, acceptance: work.delegated_by!.acceptance, steps: [] }) } : {}),
  };
}
