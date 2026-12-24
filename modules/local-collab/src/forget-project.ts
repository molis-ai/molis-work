import { existsSync } from "node:fs";
import { openServerDatabase, serverDatabaseFile, transaction } from "./database.js";

const ROOMS = "(SELECT id FROM im_rooms WHERE project_id=?)",
  MESSAGES = `(SELECT id FROM im_messages WHERE room_id IN ${ROOMS})`,
  THREADS = `(SELECT id FROM im_threads WHERE room_id IN ${ROOMS})`;

/** Everything kept of a project, each statement for the one project. The room goes last: the others are found by it. */
const FORGET = [
  // A receipt repeats what was written, so it goes with it. Which discussion it was in is only in what it repeats.
  `DELETE FROM im_receipts WHERE COALESCE(json_extract(result_json,'$.message.room_id'),json_extract(result_json,'$.thread.room_id'),
    json_extract(result_json,'$.room.id'),json_extract(result_json,'$.room_id')) IN ${ROOMS}`,
  // How far someone had read is told for the whole discussion, and only what is unread names every topic: one never opened has no position.
  `DELETE FROM im_receipts WHERE EXISTS(SELECT 1 FROM json_each(result_json,'$.unread') topic WHERE topic.key IN ${THREADS})`,
  `DELETE FROM im_message_excerpts WHERE message_id IN ${MESSAGES}`,
  `DELETE FROM im_conclusion_sources WHERE message_id IN ${MESSAGES}`,
  `DELETE FROM im_conclusions WHERE message_id IN ${MESSAGES}`,
  `DELETE FROM im_thread_context WHERE thread_id IN ${THREADS}`,
  `DELETE FROM im_read_positions WHERE room_id IN ${ROOMS}`,
  `DELETE FROM im_messages WHERE room_id IN ${ROOMS}`,
  `DELETE FROM im_threads WHERE room_id IN ${ROOMS}`,
  `DELETE FROM im_members WHERE room_id IN ${ROOMS}`,
  `DELETE FROM mw_events WHERE scope_kind='room' AND scope_id IN ${ROOMS}`,
  "DELETE FROM im_rooms WHERE project_id=?",
  "DELETE FROM mw_events WHERE scope_kind='project' AND scope_id=?",
  "DELETE FROM mw_codes WHERE project_id=?",
  "DELETE FROM mw_access WHERE project_id=?",
  "DELETE FROM mw_projects WHERE id=?",
];

/**
 * A project was deleted: its discussion goes in one transaction, together with the right to reach it. Someone writing at that moment was
 * either first, and is cleared as well, or finds neither the project nor the room. The people stay: they may be in other discussions.
 * Running it again changes nothing.
 */
export function forgetProjectDiscussion(directory: string, projectId: string): void {
  if (!existsSync(serverDatabaseFile(directory))) return;
  const storage = openServerDatabase(directory);
  try {
    // Messages and topics name each other, and every row that names one of them goes here as well. Checking each deleted message against all
    // others would hold the discussion up for seconds in a long one. This connection does nothing else.
    storage.db.pragma("foreign_keys = OFF");
    transaction(storage.db, () => { for (const sql of FORGET) storage.db.prepare(sql).run(projectId); });
  } finally { storage.close(); }
}
