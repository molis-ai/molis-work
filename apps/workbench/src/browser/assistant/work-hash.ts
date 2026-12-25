/** Where a link says which work to open: in the fragment, out of request logs and referrers. */
export const WORK_HASH = "#assistant-work=";
export const workHash = (id: string) => WORK_HASH + encodeURIComponent(id);
