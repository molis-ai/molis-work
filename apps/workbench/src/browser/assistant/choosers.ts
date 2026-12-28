import { characterRefKey } from "@molis-ai/molis-work-contracts/modules/character-refs";
import type { CharacterRoleCatalog } from "@molis-ai/molis-work-contracts/modules/characters";
import { PERSONAL_SPACE_PROJECT_ID as personalSpaceId } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AssistantCharacter, AssistantWork } from "@molis-ai/molis-work-contracts/services/assistant";
import type { MemoryConversation } from "@molis-ai/molis-work-contracts/services/memory";
import { roleRows } from "../characters/common.js";
import { workApiPath } from "./stage.js";
import type { Api, Selection, Session, View } from "./types.js";

interface Options {
  adoptView: (id: string, view: View) => boolean;
  targeting: Selection;
  getWork: () => AssistantWork | null;
  api: Api;
  paintSum: () => void;
  paintAim: (sync?: boolean) => void;
  session: Session;
}

/** What the person set for the conversation in front, or for the one the next message starts: where it is kept, whose instructions it follows, 无痕. */
export function createChoosers({ adoptView, targeting, getWork, api, paintSum, paintAim, session }: Options) {
  const selectedPartition = () => getWork()?.scope.project_id ?? ((session.curEvent || targeting.nextScope === "project") && session.project ? session.project.id : personalSpaceId);
  const partitionApi = <T>(partition: string, endpoint: string) => api<T>("", "GET", undefined, "/projects/" + encodeURIComponent(partition) + "/api/assistant/" + endpoint);

  /** 无痕 of the conversation in front, or of the one the next message starts. Undefined: it has no such choice, or it is not read yet. */
  const remembering = (): MemoryConversation | undefined => getWork() ? session.view?.work.work_id === session.curId ? session.view.remembering : undefined : targeting.nextRemembering ?? { incognito: false, no_earlier: false };
  const setRemembering = async (choice: MemoryConversation) => {
    const work = getWork();
    if (work) adoptView(work.work_id, await api(workApiPath(work.work_id, "/remembering"), "POST", choice));
    else targeting.nextRemembering = choice.incognito ? choice : undefined;
    paintAim(); paintSum();
  };

  // The role a conversation in one space follows unless the person turns it off there, as it was read last.
  let usual: { partition: string; role: AssistantCharacter | null } | undefined, reads = 0, asked: string | undefined;
  const usualHere = () => usual?.partition === selectedPartition() ? usual.role : null;
  /**
   * Read when 信息 may show it, and `again` each time the person comes to it: the default is set on another page. One that cannot be read is not shown;
   * the Host applies it all the same.
   */
  const readUsual = async (again = true) => {
    const partition = selectedPartition();
    if (!again && asked === partition) return;
    const mine = ++reads; asked = partition;
    const read = await partitionApi<{ catalog: CharacterRoleCatalog | null }>(partition, "characters").catch(() => null);
    if (mine !== reads || session.signal.aborted) return;
    if (!read) { asked = undefined; return; }
    const effective = read.catalog?.effective, key = effective?.kind === "role" ? characterRefKey(effective.role) : undefined;
    const row = key ? roleRows(read.catalog!, effective!.source === "personal" ? "personal" : "project").find(one => characterRefKey(one.ref) === key) : undefined;
    usual = { partition, role: row ? { ref: row.ref, title: row.title, character_id: row.character_id } : null };
    paintSum();
  };
  const heldRole = () => { const work = getWork(); return work ? work.character ?? null : usualHere(); };
  /** Whose instructions it follows, and whether it does. Null: no role is set where it is, or the conversation is somebody else's part. */
  const role = (): { character: AssistantCharacter; on: boolean } | null => {
    const work = getWork(), choice = work ? targeting.pendingChar : targeting.nextChar;
    if (work && (work.executor.kind === "plugin" || work.delegated_by || work.reply_target || work.arrangement)) return null;
    const held = heldRole(), character = held ?? choice ?? usualHere();
    return character && { character, on: choice === undefined ? held !== null : choice !== null };
  };
  /** For this conversation alone, from its next message on. */
  const setRole = (on: boolean) => {
    const now = role(), held = heldRole();
    if (!now) return;
    if (getWork()) targeting.pendingChar = on === (held !== null) ? undefined : on ? now.character : null;
    else targeting.nextChar = on ? undefined : null;
    paintSum();
  };
  const onPluginsChanged = () => { if (usual) void readUsual(); };
  document.addEventListener("molis-work:plugins-changed", onPluginsChanged);
  const resetChoosers = () => { reads++; usual = undefined; asked = undefined; };

  return { remembering, setRemembering, selectedPartition, partitionApi, readUsual, role, setRole, resetChoosers,
    disposeChoosers: () => { resetChoosers(); document.removeEventListener("molis-work:plugins-changed", onPluginsChanged); } };
}
