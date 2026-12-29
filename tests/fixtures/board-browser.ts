import { openGoalBrowser } from "./goal-browser.js";

/** D0292: component specimens explicitly run in a development Host, with no user setting change. */
export async function openBoardBrowser(...args: Parameters<typeof openGoalBrowser>) {
  const [t] = args, previous = process.env.MOLIS_WORK_DEVELOPER_MODE;
  process.env.MOLIS_WORK_DEVELOPER_MODE = "1";
  t.after(() => { if (previous === undefined) delete process.env.MOLIS_WORK_DEVELOPER_MODE; else process.env.MOLIS_WORK_DEVELOPER_MODE = previous; });
  return openGoalBrowser(...args);
}

/** Move the real pointer in the host page and let the control finish its hover transition. */
export async function hoverBoardControl(board: NonNullable<Awaited<ReturnType<typeof openBoardBrowser>>>, selector: string) {
  const control = `document.querySelector(${JSON.stringify(selector)})`;
  const point = await board.evaluate<{ x: number; y: number }>(`(() => {
    const button = ${control};
    button.scrollIntoView({ block: "center", behavior: "instant" });
    const box = button.getBoundingClientRect();
    return { x: box.left + box.width / 2, y: box.top + box.height / 2 };
  })()`);
  await board.command("Input.dispatchMouseEvent", { type: "mouseMoved", ...point }, board.sessionId);
  await board.waitFor(`${control}?.matches(':hover') && !${control}.getAnimations().length`);
}
