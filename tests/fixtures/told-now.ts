import type { AssistantStore } from "@molis-ai/molis-work-app-local-host/testing";

/** The person's notifications they have not seen, newest first, as a test reads them: the kind, the conversation and the words. */
export const toldNow = (notices: AssistantStore["notices"]) => notices.all.current().filter(notice => notice.state === "new")
  .map(({ notification_id, channel_id, work_id, arrived_at, content }) => ({ notification_id, channel_id, arrived_at, ...(work_id === undefined ? {} : { work_id }), ...content }));
