import { bindReadingChanges, paintReading, takenPictures, type TakenPicture } from "@molis-ai/molis-work-plugin-sdk/conversation-reading";
import { installTextForTest, sourcePreviews, type TextForTest } from "@molis-ai/molis-work-plugin-sdk/ui";
import type {} from "@molis-ai/molis-work-plugin-sdk/page-globals";
import { createUiFailureView, type UiFailureViewPorts } from "@molis-ai/molis-work-ui-host";

/** The shared failure view itself, in words of the fixture's own. */
const FAILED: Record<string, string> = { "common.recovery.retry": "重试", "common.request-client.diagnostic-id-id": "诊断号" };
const failures = createUiFailureView({ createElement: tag => document.createElement(tag) as unknown as ReturnType<UiFailureViewPorts["createElement"]>, readText: key => FAILED[key] ?? key,
  copy: async () => {}, setTimeout: (run, ms) => setTimeout(run, ms), clearTimeout: id => clearTimeout(id as number) });
failures.install(document as unknown as Parameters<typeof failures.install>[0]);
Object.assign(globalThis, { molisWorkRequest: failures });

/** The page a conversation is read on, as either end builds it: the parts, the platform's scrolling and its source previews. */
export interface DrawnTurn { readonly id: string; readonly asked: string; readonly process: string; readonly answer: string; readonly after: string }

const thread = document.querySelector<HTMLElement>("#thread")!;
const follow = window.molisFollow!(thread);
const one = (root: ParentNode, name: string) => root.querySelector<HTMLElement>(`[data-part=${name}]`)!;

export function draw(turns: readonly DrawnTurn[]): void {
  for (const turn of turns) {
    let block = thread.querySelector<HTMLElement>(`[data-turn="${turn.id}"]`);
    if (!block) {
      block = document.createElement("article");
      block.dataset.turn = turn.id;
      block.innerHTML = '<p class="asked" data-part="asked"></p><div data-part="process"></div><div data-part="answer"></div><div data-part="after"></div>';
      thread.append(block);
    }
    const asked = one(block, "asked"), answer = one(block, "answer");
    if (asked.textContent !== turn.asked) asked.textContent = turn.asked;
    if (answer.dataset.html !== turn.answer) { answer.dataset.html = turn.answer; answer.innerHTML = turn.answer; }
    paintReading(one(block, "process"), turn.process);
    paintReading(one(block, "after"), turn.after);
  }
  follow.pin();
}

export const reads: string[] = [];
let failing = 0;
const gone = () => Object.assign(new Error("没读到"), { callId: "reading-12345678" });
export const failNext = () => { failing++; };
bindReadingChanges(thread, {
  read: async id => { reads.push(id); await Promise.resolve(); if (failing) { failing--; throw gone(); } return id.endsWith("empty") ? "" : `<p id="change-${id}">${id}: ten to nine</p>`; },
  words: { loading: "正在读…", empty: "没有可看的改动" },
  opening: () => follow.release(),
});

let returned: (() => void) | undefined;
const previews = sourcePreviews(thread, { loading: "…", open: "打开原件", close: "关闭" });
export function cite(): void {
  for (const mark of thread.querySelectorAll<HTMLElement>("[data-cite]")) previews.bind(mark, { title: mark.dataset.cite!, read: async () => { if (failing) { failing--; throw gone(); } return { excerpt: "还差 6 份", open: back => { returned = back; } }; } });
}
export const comeBack = () => returned?.();

/** The words of what the page draws by itself, as the shell gives them to a page. */
export const words = (given: TextForTest): void => { installTextForTest(given); };
export const watched: string[] = [];
/** The pictures a round took, drawn again in one block as more of them come: while it goes on, a press opens the page it is at. */
export function pictures(taken: readonly TakenPicture[], live: boolean): void {
  let block = thread.querySelector<HTMLElement>("#pictures");
  if (!block) { block = document.createElement("article"); block.id = "pictures"; thread.append(block); }
  const read = async () => ({ media_type: "image/svg+xml", data: btoa('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"/>') });
  for (const node of takenPictures(block, taken, read, (before, after) => before !== after, live ? () => { watched.push(String(taken.length)); } : undefined)) if (node.parentElement !== block) block.append(node);
}
