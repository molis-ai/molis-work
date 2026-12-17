/** The plugin's id, its id within a project (the action prefix and the workbench surface), and the one object kind it owns. */
export const WORK_BRIEF_PLUGIN_ID = "1fcdcb0b-f1b8-4ae7-bed8-dc4925980bc8";
export const BRIEF_KIND = "brief";
export const WORK_BRIEF_VIEW_ID = "brief";
/** The shell presents other owners' objects in the citation, attention, changes and next-step sections. */
export const WORK_BRIEF_SLOTS = { cite: "work-brief.cite", attention: "work-brief.attention", changed: "work-brief.changed", next: "work-brief.next" } as const;
/** One artifact type for both the version menu and publication. */
export const BRIEF_ARTIFACT_TYPE_ID = "io.molis.work.work-brief.brief";
