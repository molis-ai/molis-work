export { WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_VIEW_ID } from "./model.js";
export type { BriefRecord, BriefVersion, BriefVersionHead, Cite, Claim, SourceRow } from "./model.js";
export { createWorkBriefPlugin } from "./plugin.js";
export { workBriefActions, WORK_BRIEF_WRITE } from "./store.js";
export type { BriefRefreshed, BriefSaved, BriefView } from "./store.js";
export { workBriefPresentationActions } from "./presentation.js";
