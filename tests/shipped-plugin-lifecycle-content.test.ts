// W6-02 rest (specs/archive/repository-anti-corruption/slices/w6-02-lifecycle-rest.md; RAC-1090–RAC-1094): the lifecycle walk of
// tests/fixtures/shipped-lifecycle.ts, for the shipped plugins that keep the person's titled content in a project on that
// project's supervisor: 数据表, 演示稿, 问卷, 工作流程 and 定时任务. Each person-written thing is made through the plugin's own route and read
// back from its list; the walk then removes the plugin from the project and adds it back, takes a required permission away and
// gives it back, upgrades the installation and uninstalls it, with a restart after.
import test from "node:test";
import { titlesOf, walk, type Shipped } from "./fixtures/shipped-lifecycle.js";

const CONTENT: Record<string, Shipped> = {
  dataset: { key: "dataset", plugin_id: "2c190cf4-acdf-4090-b805-ddfbc6327da3", scope: "project", joins: true,
    write: (web, routes, title) => web.post(`${routes}/datasets`, { title }),
    titles: async (web, routes) => titlesOf((await web.get<{ items: Array<{ title: string }> }>(`${routes}/datasets`)).items) },
  ppt: { key: "ppt", plugin_id: "a1be8c16-c50b-45ea-9235-3bc9a4df9e89", scope: "project", joins: true,
    write: (web, routes, title) => web.post(`${routes}/ppt`, { title }),
    titles: async (web, routes) => titlesOf((await web.get<{ items: Array<{ title: string }> }>(`${routes}/ppt`)).items) },
  form: { key: "form", plugin_id: "320281a5-951e-4d88-8059-982a0578e75e", scope: "project", joins: true,
    write: (web, routes, title) => web.post(`${routes}/forms`, { title }),
    titles: async (web, routes) => titlesOf((await web.get<{ items: Array<{ title: string }> }>(`${routes}/forms`)).items) },
  workflows: { key: "workflows", plugin_id: "738c293f-f4f6-4752-9526-2580d65c2ae4", scope: "project", joins: true,
    write: (web, routes, title) => web.post(`${routes}/workflows`, { title }),
    titles: async (web, routes) => titlesOf((await web.get<{ items: Array<{ title: string }> }>(`${routes}/workflows`)).items) },
  // In every new project by its plugin list; a daily task is what the person writes here. Its page and the AI use its actions: it has no routes.
  schedule: { key: "schedule", plugin_id: "4bf2ba62-9fbf-4992-afb8-a439d8224336", scope: "project", stops_when_removed: true,
    write: (_web, _routes, title, call) => call("schedule.tasks.create", 1, { title, instructions: "每天看一遍", repeat: { rule: { unit: "day", every: 1 }, start: "2026-12-01", time: "09:00", time_zone: null } }),
    titles: async (_web, _routes, call) => titlesOf((await call<{ items: Array<{ title: string }> }>("schedule.tasks.list", 1, {})).items) },
};

const walked = "added, removed and added back in a project, revoked, upgraded and uninstalled";
test(`RAC-1090 W6-02 数据表 (Dataset) on a project's supervisor: ${walked}`, { timeout: 180_000 }, () => walk(CONTENT.dataset!));
test(`RAC-1091 W6-02 演示稿 (PPT) on a project's supervisor: ${walked}`, { timeout: 180_000 }, () => walk(CONTENT.ppt!));
test(`RAC-1092 W6-02 问卷 (Form) on a project's supervisor: ${walked}`, { timeout: 180_000 }, () => walk(CONTENT.form!));
test(`RAC-1093 W6-02 工作流程 (Workflows) on a project's supervisor: ${walked}`, { timeout: 180_000 }, () => walk(CONTENT.workflows!));
test(`RAC-1094 W6-02 定时任务 (Schedule) on a project's supervisor: ${walked}`, { timeout: 180_000 }, () => walk(CONTENT.schedule!));
