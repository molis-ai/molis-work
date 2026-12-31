import { PERSONAL_SPACE_PROJECT_ID } from "@molis-ai/molis-work-contracts/platform/actions";
import { PLUGIN_STUDIO_AGENT_OWNER, type StudioAttachmentPort, studioDraftInstallId } from "@molis-ai/molis-work-plugin-studio";
import { attachConversationFile, type AttachmentOwner, attachmentsOf, forgetInstallationAttachments, readAttachmentTables, readConversationAttachment } from "@molis-ai/molis-work-service-materials";

/** A draft's attachments are owned under the draft, as its conversations are, so no other draft or plugin reads them. */
export const studioAttachmentOwner = (buildUuid: string): AttachmentOwner =>
  ({ plugin_id: PLUGIN_STUDIO_AGENT_OWNER, install_id: studioDraftInstallId(buildUuid), project_id: PERSONAL_SPACE_PROJECT_ID });

export function pluginStudioAttachments(home: string): StudioAttachmentPort {
  const signalled = (signal?: AbortSignal) => signal ? { signal } : {};
  return {
    attach: (buildUuid, file, signal) => attachConversationFile(home, studioAttachmentOwner(buildUuid), { file_name: file.file_name, data_base64: file.data_base64 }, signalled(signal)),
    given: buildUuid => attachmentsOf(home, studioAttachmentOwner(buildUuid)),
    read: async (buildUuid, ref, signal) => {
      const { attachment, text } = await readConversationAttachment(home, studioAttachmentOwner(buildUuid), ref, { as: "text", ...signalled(signal) });
      return { attachment, ...(text === undefined ? {} : { text }) };
    },
    tables: async (buildUuid, ref, signal) => (await readAttachmentTables(home, studioAttachmentOwner(buildUuid), ref, signalled(signal))).sheets,
    forget: buildUuid => { const { plugin_id, install_id, project_id } = studioAttachmentOwner(buildUuid); return forgetInstallationAttachments(home, plugin_id, install_id, project_id); },
  };
}
