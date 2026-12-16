import { builtinPluginUuid } from "./fixtures/builtin-plugin-uuids.js";
import assert from "node:assert/strict";
import test from "node:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { imagesManifest, IMAGES_CLIENT_FACTORY_SCRIPT } from "@molis-ai/molis-work-plugin-images";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { pluginMarketCards, railEntries } from "@molis-ai/molis-work-app-workbench";
import { SHELF_ADMIT_ACTION } from "@molis-ai/molis-work-module-shelf/contract";
import { shelfActions } from "@molis-ai/molis-work-module-shelf/surface";
import { serveHomeRuntime } from "./fixtures/home-runtime.js";
import { IMAGE_PNG, imageReply, pinImageAccountByCard } from "./fixtures/images-runtime.js";
import { httpsImageProvider } from "./fixtures/https-image-provider.js";
import type { ImageModelTemplate } from "@molis-ai/molis-work-contracts/modules/model-providers";
import type { ImageJob } from "@molis-ai/molis-work-plugin-images/contract";
import type { Page } from "@molis-ai/molis-work-contracts/platform/refresh";
import { builtinMarketDirectory, installHostUiText, runWithLocale, withConnectorConnections } from "@molis-ai/molis-work-app-local-host";
import { partitionRoot } from "@molis-ai/molis-work-module-projects";

// Since batch 108 Images is a partition plugin like any other: added to the personal space or a project, not marked personal.
test("图片插件通过Manifest进入导航和市场（分区插件），客户端可解析", () => {
  assert.equal(parsePluginManifest(imagesManifest).plugin_uuid, "9be7b865-e8f0-45b5-9a69-56d79237ad94");
  assert.equal(typeof imagesManifest.databases?.partition?.schema, "string");
  assert.deepEqual(imagesManifest.ui?.views?.find(view => view.view_id === "directory")?.refresh, { revalidate_on_visible: true }, "SLIM-20: job changes arrive by push");
  installHostUiText();
  runWithLocale("zh", () => {
    assert.equal(pluginMarketCards(builtinMarketDirectory()).find(card => card.surface === builtinPluginUuid("images"))?.id, imagesManifest.plugin_uuid);
    assert.equal(railEntries([builtinPluginUuid("images")]).find(entry => entry.surface === builtinPluginUuid("images"))?.label, "图片");
  });
  assert.doesNotThrow(() => new Function(`return (${IMAGES_CLIENT_FACTORY_SCRIPT});`));
});


test("W5-01-IMGPORT-02 HTTP Runtime binds project identity, reads bytes and saves the same image to Shelf", async t => {
  const f = await serveHomeRuntime(t), one = await f.project("Images one", [builtinPluginUuid("images")]), two = await f.project("Images two", [builtinPluginUuid("images")]);
  const server = await httpsImageProvider(t, async (request, response) => { for await (const _chunk of request) { /* drain input */ } imageReply(response); });
  const root = "/api/plugins/9be7b865-e8f0-45b5-9a69-56d79237ad94", first = `/projects/${one.project_id}${root}`, second = `/projects/${two.project_id}${root}`;
  const post = (path: string, body: object) => f.request(path, { method: "POST", body });
  const choices: { templates: ImageModelTemplate[] } = await (await f.request(first + "/connections")).json();
  assert.ok(choices.templates.length);
  for (const choice of choices.templates) {
    const reply = await post(first + "/connections", { name: choice.display_name, model: choice.model, base_url: choice.base_url, api_format: choice.api_format });
    assert.equal(reply.status, 200);
    const { connection } = await reply.json();
    assert.equal(connection.model, choice.model);
    assert.equal(connection.api_format, choice.api_format);
    assert.ok(choice.sizes.length);
  }
  // The services follow the person (batch 108): saved from either project, both see them.
  const saved = await post(first + "/connections", { name: "Runtime HTTP", api_format: "openai-images", base_url: `${server.origin}/v1`, model: "fixture" });
  assert.equal(saved.status, 200, await saved.clone().text());
  const { connection } = await saved.json();
  // Images uses only keyed services (decision 98): the person picks an account for it on the connection card.
  pinImageAccountByCard(f.home, connection, withConnectorConnections(f.home, store => store.createToken({ serviceId: "model-api", displayName: "fixture", token: "fixture-image-key" })).connection_id);
  // W1-b: a project in the body is dropped; the job belongs to the project in the route, and the other project never sees it.
  const forged = await post(first + "/jobs", { request_id: "forged", connection_id: connection.id, prompt: "forged", project_id: two.project_id });
  assert.equal(forged.status, 202, await forged.clone().text());
  const forgedJob: ImageJob = (await forged.json()).job;
  assert.equal(forgedJob.project_id, one.project_id);
  const hidden = await f.request(second + `/jobs/${forgedJob.id}`);
  assert.equal(hidden.status, 404);
  assert.partialDeepStrictEqual(await hidden.json(), { code: "images.not_found", text_key: "images.error.job-not-found" });
  assert.equal((await post(first + "/jobs", { prompt: "x".repeat(170_000) })).status, 413);
  const accepted = await post(first + "/jobs", { request_id: "real", connection_id: connection.id, prompt: "HTTP image" });
  assert.equal(accepted.status, 202, await accepted.clone().text());
  let job: ImageJob = (await accepted.json()).job;
  // S11: the HTTP edge forwards the caller's page size and the opaque continuation to the same action as MCP.
  const history = await f.request(first + "/jobs?page_size=1");
  assert.equal(history.status, 200);
  const head: Page<ImageJob> = await history.json();
  assert.equal(head.items.length, 1);
  assert.ok(head.next_cursor);
  const tail: Page<ImageJob> = await (await f.request(first + "/jobs?" + new URLSearchParams({ page_size: "1", cursor: head.next_cursor }))).json();
  assert.deepEqual(new Set([...head.items, ...tail.items].map(item => item.id)), new Set([job.id, forgedJob.id]));
  assert.equal(tail.next_cursor, null);
  assert.deepEqual(await (await f.request(second + "/jobs?page_size=1")).json(), { items: [], next_cursor: null });
  for (let attempt = 0; attempt < 100 && job.status === "running"; attempt++) {
    await new Promise(resolve => setTimeout(resolve, 20)); job = (await (await f.request(first + `/jobs/${job.id}`)).json()).job;
  }
  assert.equal(job.status, "succeeded"); assert.equal(job.project_id, one.project_id);
  const imagePath = `/jobs/${job.id}/images/${job.images[0]!.id}`;
  assert.equal((await f.request(second + imagePath)).status, 404);
  const missing = await f.request(first + `/jobs/${job.id}/images/missing`);
  assert.equal(missing.status, 404);
  assert.partialDeepStrictEqual(await missing.json(), { code: "images.not_found", text_key: "images.error.image-not-found" });
  const image = await f.request(first + imagePath);
  assert.equal(image.status, 200); assert.match(image.headers.get("content-type") ?? "", /image\/png/);
  assert.match(image.headers.get("content-disposition") ?? "", /^inline;/);
  assert.equal(Buffer.from(await image.arrayBuffer()).toString("base64"), IMAGE_PNG);
  const download = await f.request(first + imagePath + "?download=1&name=retained.png");
  assert.match(download.headers.get("content-disposition") ?? "", /^attachment;.*retained\.png/);
  // RAC-1881, RAC-1882: the saved name is cut at 80 whole characters. Half of one makes the Content-Disposition name unencodable, so the download used to fail with a 500.
  const named = async (asked: string) => {
    const reply = await f.request(first + imagePath + "?download=1&name=" + encodeURIComponent(asked)), header = reply.headers.get("content-disposition");
    await reply.arrayBuffer();
    return { status: reply.status, filename: header === null ? null : decodeURIComponent(header.slice(header.indexOf("''") + 2)) };
  };
  const wide = (count: number) => "😀".repeat(count);
  for (const c of [
    { rac: "RAC-1881", name: "79 letters and an emoji", asked: "a".repeat(79) + wide(1), filename: "a".repeat(79) + wide(1) + ".png" },
    { rac: "RAC-1881", name: "80 emoji", asked: wide(80), filename: wide(80) + ".png" },
    { rac: "RAC-1881", name: "81 emoji are cut to 80", asked: wide(81), filename: wide(80) + ".png" },
    { rac: "RAC-1882", name: "a name that fits", asked: "留一张", filename: "留一张.png" },
    { rac: "RAC-1882", name: "a name that already ends in the extension", asked: "pic.PNG", filename: "pic.PNG" },
    { rac: "RAC-1882", name: "forbidden characters become spaces", asked: "a/b:c", filename: "a b c.png" },
  ]) await t.test(`${c.rac} ${c.name}`, async () => assert.deepEqual(await named(c.asked), { status: 200, filename: c.filename }));
  // IMAGES-SHELF-01: the real Shelf action receives the copy through the shared action contract.
  assert.equal(shelfActions.admit, SHELF_ADMIT_ACTION);
  const kept = await post(first + imagePath + "/shelf", { filename: "留一张.png" });
  assert.equal(kept.status, 200, await kept.clone().text());
  const { item } = await kept.json(); assert.equal(item.name, "留一张.png"); assert.equal(item.mime, "image/png");
  assert.equal((await post(second + imagePath + "/shelf", {})).status, 404);
  assert.equal((await f.request(second + `/jobs/${job.id}`, { method: "DELETE" })).status, 404);
  assert.equal((await f.request(first + `/jobs/${job.id}`, { method: "DELETE" })).status, 200);
  assert.equal(existsSync(join(partitionRoot(f.home, one.project_id), "plugin-files", imagesManifest.plugin_uuid, "assets", job.images[0]!.filename)), false);
  assert.equal((await f.request(first + `/jobs/${job.id}`)).status, 404);
});
