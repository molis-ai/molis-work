import { PAGES_PLUGIN_ID } from "./contract.js";

/** The menu and the templates action share the card labels. Only the action needs the document bodies. */
export const TEMPLATE_CARDS = {
  "meeting-notes": { icon: "calendar", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.meeting-notes.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.meeting-notes.summary" } },
  "weekly-report": { icon: "rows", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.weekly-report.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.weekly-report.summary" } },
  "project-plan": { icon: "flag", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.project-plan.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.project-plan.summary" } },
  "prd": { icon: "file", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.prd.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.prd.summary" } },
  "sprint-retro": { icon: "refresh", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.sprint-retro.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.sprint-retro.summary" } },
  "user-interview": { icon: "user", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.user-interview.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.user-interview.summary" } },
  "okr": { icon: "target", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.okr.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.okr.summary" } },
  "postmortem": { icon: "alert", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.postmortem.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.postmortem.summary" } },
  "tech-design": { icon: "code", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.tech-design.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.tech-design.summary" } },
  "competitor": { icon: "eye", title: { owner: PAGES_PLUGIN_ID, key: "pages.template.competitor.title" }, summary: { owner: PAGES_PLUGIN_ID, key: "pages.template.competitor.summary" } },
} as const;
