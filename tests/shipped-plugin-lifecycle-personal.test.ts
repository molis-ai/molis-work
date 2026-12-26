// W6-02 rest (specs/archive/repository-anti-corruption/slices/w6-02-lifecycle-rest.md; RAC-1095–RAC-1098): the lifecycle walk of
// tests/fixtures/shipped-lifecycle.ts, for the former personal plugins 问题 (Issues), 知识库 (Cognia) and 图片 (Images). Since batch
// 108 each runs as its own instance in each partition it is added to, with that partition's library. Each thing is made through the plugin's own route and read back from
// its list; the walk then removes the plugin from the project and adds it back, takes a required permission away and gives it back,
// upgrades the installation and uninstalls it, with a restart after.
import test from "node:test";
import { titlesOf, walk, type Shipped } from "./fixtures/shipped-lifecycle.js";

const PERSONAL: Record<string, Shipped> = {
  issues: { key: "issues", plugin_id: "1af96624-4c5a-46a1-a53e-e5e5c6fdb973", scope: "project", joins: true,
    write: (web, routes, title) => web.post(`${routes}/create`, { title, type: "bug", description: "第一稿" }),
    titles: async (web, routes) => titlesOf((await web.get<{ items: Array<{ title: string }> }>(`${routes}/list`)).items) },
  cognia: { key: "cognia", plugin_id: "1057ecf4-58a6-4c70-9d49-8f55c16483f6", scope: "project", joins: true,
    write: (web, routes, title) => web.post(`${routes}/library/materials`, { title, body: "材料" }),
    titles: async (web, routes) => titlesOf((await web.get<{ items: Array<{ title: string }> }>(`${routes}/library`)).items) },
  // What the walk writes of Images is a generation, listed by its words. The person's image service is saved in the model settings first;
  // it is at a reserved `.example` name that reaches nothing, so the generation fails and stays as a record.
  images: { key: "images", plugin_id: "9be7b865-e8f0-45b5-9a69-56d79237ad94", scope: "project", joins: true,
    write: async (web, routes, prompt) => {
      process.env.MOLIS_WORK_SECRET_BACKEND ??= "file";
      await web.post("/api/settings/models/lifecycle-images", { display_name: "Lifecycle images", base_url: "https://images.fixture.example/v1", api_format: "openai-images", enabled: true,
        api_key: "fixture-image-key", models: [{ model_id: "fixture", enabled: true }] });
      return web.post(`${routes}/jobs`, { request_id: prompt, prompt });
    },
    titles: async (web, routes) => (await web.get<{ items: Array<{ prompt: string }> }>(`${routes}/jobs`)).items.map(job => job.prompt) },
};

const walked = "added, removed and added back in a project, revoked, upgraded and uninstalled";
test(`RAC-1095 W6-02 问题 (Issues) in a project's partition: ${walked}`, { timeout: 180_000 }, () => walk(PERSONAL.issues!));
test(`RAC-1096 W6-02 知识库 (Cognia) in a project's partition: ${walked}`, { timeout: 180_000 }, () => walk(PERSONAL.cognia!));
test(`RAC-1097 W6-02 图片 (Images) in a project's partition: ${walked}`, { timeout: 180_000 }, () => walk(PERSONAL.images!));
