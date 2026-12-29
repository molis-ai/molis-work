import type { AssistantMaterial } from "@molis-ai/molis-work-contracts/services/assistant";
import type { AgentStartExecution, AgentTextMaterial } from "@molis-ai/molis-work-contracts/services/agent-host";
import { ROUND_TEXT_READER } from "@molis-ai/molis-work-contracts/text-range";
import { zonedTimestamp } from "@molis-ai/molis-work-plugin-sdk";
import type { AssistantAttachmentPort } from "./assistant-attachments.js";
import { isExternalSessionMaterial, isMaterialExcerpt, type ReadMaterial } from "./assistant-external-sessions.js";
import type { AssistantStore } from "./assistant-store.js";

/** Reads one listed attachment as it is kept now; undefined when it is no longer there to read. Any other failure is thrown: it can be tried again. */
export type EarlierTextReader = (id: string, signal: AbortSignal) => ReturnType<NonNullable<AgentStartExecution["readHeldText"]>>;

/**
 * Text the person gave this conversation as their own copy: pasted, a file, or a web page they brought. Whatever has another owner
 * (a picked object, project knowledge, an outside session, their terminal) or was only a draft on a page is not among them: it is
 * read again through its owner under the round's own permissions, or stays with the round it was sent in.
 */
function keptText(material: ReadMaterial): boolean {
  return material.explicit && (material.kind === "text" || material.kind === "file") && Boolean(material.file_attachment || material.text?.trim())
    && !material.object && !material.reference && !material.reading && !material.draft && !material.terminal && !material.handed_over
    && !isExternalSessionMaterial(material) && !(material.source && (material.source.plugin_id || !material.url));
}

/** The attachment store's own answers that the document is gone or its bytes can no longer be used. */
const GONE: ReadonlySet<unknown> = new Set(["material.attachment.not_found", "material.attachment.unreadable"]);

/**
 * The text attachments of this conversation's earlier rounds, as a list the round chooses from, and the reader behind it. The text itself
 * stays in the conversation where it was given; the list is how it is read again once a compaction has taken it. A read finds the material again in its round, so one withdrawn since the list was made is refused.
 */
export function earlierAttachments(store: Pick<AssistantStore, "get" | "rounds">, attachments: Pick<AssistantAttachmentPort, "holds" | "read"> | undefined,
  actorId: string, workId: string, zone: string): { material: AgentTextMaterial; read: EarlierTextReader } | undefined {
  const holds = (material: AssistantMaterial) => !material.file_attachment || Boolean(attachments?.holds(material.file_attachment));
  // Numbered before the withdrawn ones are left out: a number the conversation has already used keeps meaning the same attachment.
  const counts = new Map<string, number>();
  const given = store.rounds(workId).flatMap((round, at) => round.materials.flatMap((material, index) => keptText(material) ? [{ round, at, material, index }] : []))
    .map((entry, index) => {
      const { title } = entry.material, nth = (counts.get(title) ?? 0) + 1;
      counts.set(title, nth);
      return { ...entry, id: `earlier-${index + 1}`, title, nth };
    });
  const listed = given.filter(entry => holds(entry.material));
  if (!listed.length) return;
  const places = new Map(listed.map(({ id, round, index }) => [id, { run_id: round.run_id, index }]));
  return {
    material: { material_id: "earlier-attachments", title: "Earlier attachments", text: JSON.stringify({ tool: ROUND_TEXT_READER,
      attachments: listed.map(({ id, title, material, at, round }) => ({ id, title, ...(isMaterialExcerpt(material) ? { clipped: true } : {}), round: at + 1, sent_at: zonedTimestamp(Date.parse(round.started_at), zone) })) }),
      listed_texts: listed.map(({ id, title, nth }) => ({ id, title, ...(counts.get(title)! > 1 ? { nth } : {}) })) },
    async read(id, signal) {
      const place = places.get(id);
      if (!place) return;
      store.get(actorId, workId);
      const material = store.rounds(workId).find(round => round.run_id === place.run_id)?.materials[place.index];
      if (!material || !keptText(material) || !holds(material)) return;
      if (!material.file_attachment) return material.text ? { text: material.text } : undefined;
      const kept = await attachments!.read(material.file_attachment, { as: "text", signal }).catch((error: unknown) => {
        if (GONE.has((error as { code?: unknown } | null)?.code)) return undefined;
        throw error;
      });
      return kept?.text ? { text: kept.text, quotes: [material.file_attachment] } : undefined;
    },
  };
}
