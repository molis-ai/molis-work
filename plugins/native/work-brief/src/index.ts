export { WORK_BRIEF_PLUGIN_ID, WORK_BRIEF_VIEW_ID } from "./identity.js";
export { createWorkBriefPlugin } from "./plugin.js";
export { workBriefActions, WORK_BRIEF_WRITE } from "./actions.js";
export type { BriefRefreshed, BriefSaved, BriefView } from "./actions.js";
export { workBriefPresentationActions } from "./presentation.js";
export type { BriefRecord, BriefVersion, BriefVersionHead, Cite, Claim, SourceRow } from "./model.js";
