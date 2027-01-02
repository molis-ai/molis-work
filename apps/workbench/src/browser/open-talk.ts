/** Whether the Assistant is on this page: the settings opened by their own address are a page without it. */
export const talksHere = (): boolean => document.querySelector("[data-assistant-panel]") !== null;
/** One of the person's conversations with the Assistant, in its panel beside the page they are on. */
export const openTalk = (work_id: string): void => { document.dispatchEvent(new CustomEvent("molis:assistant-open", { cancelable: true, detail: { work_id } })); };
