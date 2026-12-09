/**
 * The Assistant names a new work with the Home's text model in the background (`assistant.work-title`, decision 90): a loopback
 * model that scripts a round's turns tells that request apart by the registered instruction's opening, in either shipped language,
 * and answers it without spending one of the round's turns.
 */
const OPENINGS = ["Write a short title for a piece of work the person just asked the assistant to do", "给用户刚交给助理的一件工作起一个简短的标题"];

export const WORK_TITLE = "测试工作";

export function isWorkTitle(raw: string): boolean {
  return OPENINGS.some(opening => raw.includes(opening));
}
