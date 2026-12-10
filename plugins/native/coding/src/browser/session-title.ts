import { sessionTitleText, type SessionTitleSource } from "../session-title.js";

/**
 * A session title as a person reads it (`sessionTitleText`, `../session-title.js`): the untitled marker in the language of the
 * page, and the delegation mark beside the title of a session made for a delegation. Everything that shows a title to a person,
 * gives it to the shell or puts it in the Assistant's context goes through here; comparing, saving and the rename field keep the
 * raw value.
 */
export function sessionTitle(session: SessionTitleSource | null | undefined): string {
  return sessionTitleText(session, "");
}
