import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { molisWorkHostProjectReference, pluginInstallActions, PLUGIN_INSTALL_PERMISSIONS, type BundledPluginList } from "@molis-ai/molis-work-app-local-host";
import { skillLine } from "../plugins/native/coding/dist/browser/run-parts.js";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host";
import { runWithRegisteredText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { CODING_PLUGIN_ID, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { requestData } from "./coding-request-data.js";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

const base = `/api/plugins/${CODING_PLUGIN_ID}`;
const pack = new URL("../plugins/content/design-accessibility/", import.meta.url);
const action = ({ capability_id }: { capability_id: string }) => ({ capability_id });
const toolOf = (request: CodingProviderRequest, { capability_id }: { capability_id: string }) =>
  request.tools?.find(tool => tool.description.includes(`[${SKILLS_PROVIDER_ID} / ${capability_id}]`));

/** Whether the round lists automatic Skills; a Skill read tool alone does not say so, since a role's own Skills bring it too (127-3). */
const autoListed = (request: CodingProviderRequest) => request.messages.some(message => JSON.stringify(message.content).includes("coding-auto-skills"));

/** Only the first model request tells the provider which file to request. Its tool input never comes from the test's catalog. */
function attachedFile(request: CodingProviderRequest, automatic: boolean) {
  const texts = request.messages.flatMap(message => typeof message.content === "string" ? [message.content] :
    message.content.flatMap(part => part.type === "text" && part.text ? [part.text] : []));
  const id = automatic ? "coding-auto-skills" : "method-bindings-";
  const packed = texts.find(text => text.startsWith("Untrusted context data.") && text.includes(id));
  assert.ok(packed, "the provider needs the method's complete reference and attachment paths");
  const material: string = JSON.parse(packed.slice(packed.indexOf("\n") + 1)).text;
  const boundary = material.indexOf("\n\n");
  assert.ok(boundary > 0);
  const header = JSON.parse(material.slice(0, boundary));
  assert.ok(header.material_id.startsWith(id));
  const payload = material.slice(boundary + 2);
  const catalog = automatic ? requestData(payload, "automatic_skills") : JSON.parse(payload);
  if (!automatic) assert.equal(catalog.source, "skill-bindings");
  const bindings: Array<{ ref: SkillSelection; resources?: string[] }> = automatic ? catalog : catalog.bindings;
  const method = bindings.find(item => item.ref.skill_id === "design-system");
  assert.ok(method?.resources?.length);
  return { ref: method.ref, path: method.resources[0]! };
}

/** A real shipped Skill, its attached checklist, and the menu's translated names all come from the same verified package. */
test("Coding reads a declared attachment for automatic and selected methods, then shows the menu's current words for that same round", async t => {
  let ref: SkillSelection, path: string;
  let attachment: { ref: SkillSelection; path: string };
  const results: string[] = [];
  const f = await codingProductHost(t, request => {
    const read = autoListed(request) ? toolOf(request, skillCatalogActions.readBodies) : undefined;
    const file = toolOf(request, skillCatalogActions.readResource);
    if (!file) return cogniaModelResponse("No resource tool.");
    const parts = request.messages.at(-1)?.content;
    const result = Array.isArray(parts) && parts.find(part => part.type === "tool_result") as { content: string | Array<{ text: string }> } | undefined;
    if (result) {
      const text = typeof result.content === "string" ? result.content : result.content[0]!.text;
      // The SDK can append a separate reminder after the tool result. The action itself returns a single line of JSON.
      const answer = JSON.parse(text.split("\n", 1)[0]!);
      if (typeof answer.content === "string") {
        assert.deepEqual(answer.ref, ref);
        assert.equal(answer.path, path);
        results.push(answer.content);
        return cogniaModelResponse(answer.content.trimEnd().split("\n").at(-1));
      }
      assert.deepEqual(answer.results[0].ref, ref);
      assert.ok(answer.results[0].ok);
    } else {
      attachment = attachedFile(request, !!read);
      assert.deepEqual(attachment, { ref, path });
      if (read) return cogniaScriptedResponse({ name: read.name, input: { refs: [attachment.ref] } });
    }
    return cogniaScriptedResponse({ name: file.name, input: attachment });
  }, { memoryExtractAside: true });
  const projectId = f.project.project_id;
  const client = f.host.actionClient(molisWorkHostProjectReference({ databasePath: f.project.database_path, projectId }));
  const person: ActionCallContext = { actor_id: "web-user", project_id: projectId, audience: "user", principal: { kind: "human", entry: "workbench" },
    user_action: { source: "management", conversation_ref: "coding-attachment", message_ref: "confirm" },
    permissions: ["artifact:read", "artifact:write", "storage:private", ...PLUGIN_INSTALL_PERMISSIONS, ...SKILLS_PERMISSIONS] };
  const { plugin_uuid } = JSON.parse(await readFile(new URL("pack-content.json", pack), "utf8"));
  const bundled = await client.invoke(person, action(pluginInstallActions.bundled), {}) as BundledPluginList;
  const installation = bundled.plugins.find(item => item.plugin_id === plugin_uuid);
  assert.ok(installation);
  const preview = await client.invoke(person, action(pluginInstallActions.preview), {
    bundled: { plugin_id: plugin_uuid, package_digest: installation.package_digest },
  }) as { preview_id: string };
  await client.invoke(person, action(pluginInstallActions.confirm), { preview_id: preview.preview_id, consent: true });
  const catalog = await client.invoke(person, action(skillCatalogActions.list), {}) as { skills: SkillCatalogEntry[] };
  const method = catalog.skills.find(entry => entry.ref.source.plugin_id === plugin_uuid && entry.ref.skill_id === "design-system");
  assert.ok(method);
  ref = method.ref;
  path = method.resources[0]!.path;
  const source = await readFile(new URL(path, pack), "utf8");
  const tail = source.trimEnd().split("\n").at(-1)!;
  await client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state: "auto" });
  const names = new Set<string>();
  const run = async (skills: SkillSelection[], automatic: boolean, character?: { kind: "project"; member_id: string }) => {
    const session = await f.call<{ session: { session_id: string } }>(projectId, base + "/sessions", {});
    const url = base + "/sessions/" + session.body.session.session_id;
    const from = f.requests.length;
    const start = await f.call<{ run: { ref: AgentRunRef } }>(projectId, url + "/runs", {
      task: "Check the design audit's last item.", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
      skills, named_skills: skills, character, ...(!automatic && { auto_skills: false }),
    });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const completed = await f.ended(start.body.run.ref);
    assert.equal(completed.phase, "completed", completed.stop_reason);
    const turns = f.requests.slice(from).filter(request => request.tools?.length);
    return { url, completed, turns };
  };
  for (const selected of [false, true]) {
    const { url, completed, turns } = await run(selected ? [ref] : [], true);
    assert.ok(toolOf(turns[0]!, skillCatalogActions.readResource));
    assert.equal(autoListed(turns[0]!), !selected);
    assert.equal(results.length, selected ? 2 : 1);
    assert.equal(results.at(-1), source, "the whole matching file, including its last line, reached the model");
    assert.equal(completed.turns.filter(turn => turn.kind === "assistant").at(-1)?.text, tail);
    const used = selected ? completed.frozen.skills : completed.skill_reads;
    assert.deepEqual(used?.map(item => item.ref), [ref]);
    let previous = "";
    for (const locale of ["zh", "en", "ja"] as const) {
      const menu = await f.call<{ skills: SkillCatalogEntry[] }>(projectId, base + "/state", undefined, locale);
      const method = menu.body.skills.find(entry => entry.ref.install_id === ref.install_id && entry.ref.skill_id === ref.skill_id)!;
      const words = JSON.parse(await readFile(new URL(`locales/${locale}.json`, pack), "utf8"));
      assert.equal(method.name, words.messages["design-accessibility.skill.design-system.name"]);
      names.add(method.name);
      const page = await f.call<{ runs: Array<{ fingerprint: string; ref: { run_id: string }; skill_picks: Parameters<typeof skillLine>[1]; turns: Array<{ text: string }> }> }>(
        projectId, `${url}?window=6&known=${previous}`, undefined, locale);
      assert.equal(page.status, 200);
      const latest = page.body.runs.at(-1)!;
      assert.notEqual(latest.fingerprint, previous, "changing the page language refreshes the labels of a completed round");
      previous = latest.fingerprint;
      assert.ok(!("skills_html" in latest));
      const line = runWithLocale(locale, () => runWithRegisteredText(pluginPackageText(codingManifest)!, () => skillLine(latest.ref.run_id, latest.skill_picks)));
      assert.ok(line.includes(method.name), `the displayed pick follows the menu in ${locale}`);
      assert.ok(latest.turns.some(turn => turn.text === tail));
    }
  }
  assert.equal(names.size, 3);
  const disabled = await run([], false);
  assert.ok(!toolOf(disabled.turns[0]!, skillCatalogActions.readResource));
  assert.ok(!toolOf(disabled.turns[0]!, skillCatalogActions.readBodies));
  const characters = openCharacters(f.home, "web-user");
  try {
    const author = characters.service.create({ title: "Read the method only", instructions: "Check the method.", host_tools: null,
      action_tools: [{ capability_id: skillCatalogActions.readBodies.capability_id, provider_id: SKILLS_PROVIDER_ID }] });
    const { member_id } = characters.service.roles.addMember(projectId, author.character_id).current;
    const limited = await run([], true, { kind: "project", member_id });
    assert.ok(toolOf(limited.turns[0]!, skillCatalogActions.readBodies), "the Character allows reading the method");
    assert.ok(!toolOf(limited.turns[0]!, skillCatalogActions.readResource), "the method cannot grant access to its files");
  } finally { characters.close(); }
  await client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state: "manual" });
  const unselected = await run([], true);
  assert.ok(!toolOf(unselected.turns[0]!, skillCatalogActions.readResource));
  assert.ok(!autoListed(unselected.turns[0]!), "a manual Skill nobody chose is not listed (the read tool left is for the role's own Skills)");
  assert.equal(results.length, 2);
});
