import { CONVERSATION_ATTACHMENT_IMAGE_TYPES, CONVERSATION_ATTACHMENT_SUBJECT_KIND } from "@molis-ai/molis-work-contracts/services/materials";
import type { AgentStartRequest } from "@molis-ai/molis-work-contracts/services/agent-host";
import { agentErrors } from "./errors.js";
import type { AgentStartAuthority } from "./index.js";

/**
 * The pictures a round brings, read for the caller from its own conversation attachments (platform capability audit §6): only
 * references come in the request, and the bytes are the platform's, so a picture attached before a restart still goes. A reference
 * that is not an attachment, one the caller does not own, or one that is not a picture the model can be shown refuses the round.
 */
export async function attachedImages(request: Pick<AgentStartRequest, "image_materials">, authority: Pick<AgentStartAuthority, "attachmentImage">): Promise<Array<{ material_id: string; bytes: Uint8Array }>> {
  const wanted = request.image_materials ?? [];
  if (!wanted.length) return [];
  if (new Set(wanted.map(item => item.material_id)).size !== wanted.length) throw agentErrors.capability_unavailable("Duplicate image in this run", { key: "workbench.agent-host.error.images-duplicate" });
  const read = authority.attachmentImage;
  if (!read) throw agentErrors.capability_unavailable("Caller cannot send images to the model", { key: "workbench.agent-host.error.images-unsupported" });
  return Promise.all(wanted.map(async item => {
    if (item.attachment?.subject?.kind !== CONVERSATION_ATTACHMENT_SUBJECT_KIND) throw agentErrors.capability_unavailable("Image is not a conversation attachment", { key: "workbench.agent-host.error.image-source", args: { title: item.title } });
    const image = await read(item.attachment);
    if (!(CONVERSATION_ATTACHMENT_IMAGE_TYPES as readonly string[]).includes(image.media_type) || image.media_type !== item.media_type) throw agentErrors.capability_unavailable("Attachment is not a supported model image", { key: "workbench.agent-host.error.image-type", args: { title: item.title } });
    return { material_id: item.material_id, bytes: image.bytes };
  }));
}
