import type * as Meet from "../meet/entry.js";
import { settingsPath } from "../settings/assets.js";
import { showAssistant } from "../assistant-shown.js";
import { EASE, still } from "../meet/still.js";
import { toastFailure } from "../browser-utils.js";

export interface MeetingEnds { back(): void; done(): void }
export const meetingContext = () => molisWorkRequest<{ account_name: string | null; taken: string[] }>("/api/assistant/introduction");

/** The Assistant goes from where it stood on the stage to its small place beside what it says next. */
function settleInto(figure: HTMLElement, place: HTMLElement | null) {
  if (!place || still()) return;
  const from = figure.style, to = place.getBoundingClientRect(), box = { left: parseFloat(from.left), top: parseFloat(from.top), width: parseFloat(from.width) };
  if (!to.width || !box.width) return;
  const scale = box.width / to.width, dx = box.left + box.width / 2 - to.left - to.width / 2, dy = box.top + box.width / 2 - to.top - to.height / 2;
  Object.assign(figure.style, { left: to.left + "px", top: to.top + "px", width: to.width + "px", height: to.height + "px" });
  document.body.append(figure); place.style.visibility = "hidden";
  figure.animate([{ transform: `translate(${dx}px, ${dy}px) scale(${scale})` }, { transform: `translate(${dx * .45}px, ${dy * .45 - 60}px) scale(${1 + (scale - 1) * .42})`, offset: .45 }, { transform: "none" }], { duration: 860, easing: EASE })
    .onfinish = () => { figure.remove(); place.style.visibility = ""; };
}

/** The first meeting over the first run's page. What cannot be opened or read is said, and the first run goes on without it: Settings › Names has it too. */
export async function openMeeting(over: HTMLElement, ends: MeetingEnds, atEnd = false): Promise<void> {
  try {
    const [{ open }, context] = await Promise.all([import(settingsPath("meet")) as Promise<typeof Meet>, meetingContext()]);
    await open({ atEnd, ...(context.account_name ? { accountName: context.account_name } : {}), taken: context.taken, back: ends.back, done(identity, figure) {
      showAssistant(identity); ends.done();
      if (figure) settleInto(figure, over.querySelector<HTMLElement>(".ob-who .mw-assistant-face"));
    } });
  } catch (failure) {
    toastFailure(failure);
    ends.done();
  }
}
