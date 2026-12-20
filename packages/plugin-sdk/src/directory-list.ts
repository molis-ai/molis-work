import { bindActionHandler, type ActionCallContext, type ActionDefinition, type ActionHandlerBinding } from "@molis-ai/molis-work-contracts/platform/actions";
import type { DirectoryList, DirectoryListInput, DirectoryListSection } from "@molis-ai/molis-work-contracts/platform/workbench-directory";

/** Keep the first `limit` rows in the plugin's order and count the rest; a section left without rows goes with them. */
export function directoryList(sections: readonly DirectoryListSection[], limit: number): DirectoryList {
  let room = Math.max(0, Number.isFinite(limit) ? Math.floor(limit) : 0), more = 0;
  const shown = sections.map(section => {
    const rows = section.rows.slice(0, room);
    room -= rows.length; more += section.rows.length - rows.length;
    return { ...section, rows };
  }).filter(section => section.rows.length);
  return { sections: shown, more };
}

/** The plugin's directory: it says the sections in its own order and this keeps to the room the directory has. */
export function bindDirectoryListHandler(definition: ActionDefinition<DirectoryListInput, DirectoryList>,
  list: (caller: ActionCallContext) => readonly DirectoryListSection[] | Promise<readonly DirectoryListSection[]>): ActionHandlerBinding {
  return bindActionHandler(definition, async (input, caller) => directoryList(await list(caller), input.limit));
}
