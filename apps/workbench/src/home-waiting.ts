/** Where the first things of a project's home will stand, while they are read. */
export function renderHomeWaiting(): string {
  const line = (kind: string) => `<span class="mw-skeleton home-waiting__${kind}"></span>`;
  return `<div class="home-waiting" aria-hidden="true">${line("lead")}${line("title")}${
    `<div class="home-waiting__row">${line("time")}<div>${line("name")}${line("note")}</div></div>`.repeat(4)}</div>`;
}
