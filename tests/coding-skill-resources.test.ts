import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { molisWorkHostProjectReference, pluginInstallActions, PLUGIN_INSTALL_PERMISSIONS, type BundledPluginList } from "@molis-ai/molis-work-app-local-host/testing";
import { skillLine } from "../plugins/native/coding/dist/browser/run-parts.js";
import { pluginPackageText } from "@molis-ai/molis-work-app-local-host/testing";
import { runWithRegisteredText, runWithLocale } from "@molis-ai/molis-work-host-base";
import { CODING_PLUGIN_ID, codingManifest } from "@molis-ai/molis-work-plugin-coding";
import type { ActionCallContext } from "@molis-ai/molis-work-contracts/platform/actions";
import type { AgentRunRef } from "@molis-ai/molis-work-contracts/services/agent-host";
import type { SkillSelection } from "@molis-ai/molis-work-contracts/services/agent-definitions";
import { SKILLS_PERMISSIONS, SKILLS_PROVIDER_ID, skillCatalogActions, type SkillCatalogEntry } from "@molis-ai/molis-work-contracts/services/skills";
import { openCharacters } from "./fixtures/characters-store.js";
import { codingProductHost, type CodingProviderRequest } from "./fixtures/coding-product-host.js";
import { cogniaModelResponse, cogniaScriptedResponse } from "./fixtures/cognia-model-response.js";

const base = `/api/plugins/${CODING_PLUGIN_ID}`;
const pack = new URL("../plugins/content/design-accessibility/", import.meta.url);
const action = ({ capability_id }: { capability_id: string }) => ({ capability_id });
const through = ({ capability_id }: { capability_id: string }, input: unknown) => ({ name: "read-capability", input: { capability_id, provider_id: SKILLS_PROVIDER_ID, input } });

/** What the model's last call came back with, without what the SDK adds after it. */
function toolResult(request: CodingProviderRequest) {
  const parts = request.messages.at(-1)?.content;
  const result = Array.isArray(parts) && parts.find(part => part.type === "tool_result") as { content: string | Array<{ text: string }> } | undefined;
  return result ? JSON.parse((typeof result.content === "string" ? result.content : result.content[0]!.text).split("\n", 1)[0]!) : undefined;
}

/** The attachment of the method picked for the round, as the Host tells the round beside the method. Its input never comes from the test's catalog. */
function attachedFile(request: CodingProviderRequest) {
  const texts = request.messages.flatMap(message => typeof message.content === "string" ? [message.content] :
    message.content.flatMap(part => part.type === "text" && part.text ? [part.text] : []));
  const packed = texts.find(text => text.startsWith("Untrusted context data.") && text.includes("method-bindings"));
  assert.ok(packed, "the provider needs the method's complete reference and attachment paths");
  const material: string = JSON.parse(packed.slice(packed.indexOf("\n") + 1)).text;
  // How it is used stands ahead of it.
  const catalog = JSON.parse(material.slice(material.lastIndexOf("\n\n") + 2));
  assert.equal(catalog.source, "skill-bindings");
  const method = (catalog.bindings as Array<{ ref: SkillSelection; resources?: string[] }>).find(item => item.ref.skill_id === "design-system");
  assert.ok(method?.resources?.length);
  return { ref: method.ref, path: method.resources[0]! };
}

/** A real shipped Skill, its attached checklist, and the menu's translated names all come from the same verified package. */
test("Coding reads a declared attachment for automatic and selected methods, then shows the menu's current words for that same round", async t => {
  let ref: SkillSelection, path: string;
  let automatic = true, quiet = false, bare = false, attachment: { ref: unknown; path: string } | undefined;
  // Whether the round's directory names the method. Other Skills are in use as well, so the directory itself is nearly always there.
  let listed = false;
  const results: string[] = [];
  const f = await codingProductHost(t, request => {
    if (!request.tools?.length) return cogniaModelResponse("{}");
    const answer = toolResult(request);
    if (!answer) {
      attachment = undefined;
      return bare ? cogniaModelResponse("Nothing to read.") : cogniaScriptedResponse({ name: "read-round-text", input: { id: "methods", offset: 0 } });
    }
    // The directory: the method's own handle and the paths of its files, enough to read both.
    if (typeof answer.text === "string") {
      const row = (JSON.parse(answer.text.split("\n").at(-1)!) as Array<{ handle: string; name: string; resources?: string[] }>).find(item => item.resources?.includes(path));
      listed = Boolean(row);
      if (quiet) return cogniaModelResponse("Nothing to read.");
      if (!automatic) {
        attachment = attachedFile(request);
        assert.deepEqual(attachment, { ref, path });
        return cogniaScriptedResponse(through(skillCatalogActions.readResource, attachment));
      }
      assert.ok(row, "the directory names the method's files");
      attachment = { ref: row.handle, path };
      return cogniaScriptedResponse(through(skillCatalogActions.readBodies, { refs: [row.handle] }));
    }
    if (typeof answer.content === "string") {
      assert.deepEqual(answer.ref, ref);
      assert.equal(answer.path, path);
      results.push(answer.content);
      return cogniaModelResponse(answer.content.trimEnd().split("\n").at(-1));
    }
    assert.deepEqual(answer.results[0].ref, ref);
    assert.ok(answer.results[0].ok);
    return cogniaScriptedResponse(through(skillCatalogActions.readResource, attachment));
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
  const run = async (skills: SkillSelection[], more: { auto_skills?: false; quiet?: true; character?: { kind: "project"; member_id: string } } = {}) => {
    automatic = !skills.length; quiet = more.quiet === true; bare = more.auto_skills === false; listed = false;
    const session = await f.call<{ session: { session_id: string } }>(projectId, base + "/sessions", {});
    const url = base + "/sessions/" + session.body.session.session_id;
    const start = await f.call<{ run: { ref: AgentRunRef } }>(projectId, url + "/runs", {
      task: "Check the design audit's last item.", intent: "discuss", workspace_id: f.workspaceId, provider_id: "fixture", model_id: "fixture-model",
      skills, named_skills: skills, character: more.character, ...(more.auto_skills === false && { auto_skills: false }),
    });
    assert.equal(start.status, 200, JSON.stringify(start.body));
    const completed = await f.ended(start.body.run.ref);
    assert.equal(completed.phase, "completed", completed.stop_reason);
    return { url, completed, listed, directory: completed.frozen.text_materials.some(item => item.material_id === "methods") };
  };
  for (const selected of [false, true]) {
    const { url, completed, listed } = await run(selected ? [ref] : []);
    assert.equal(listed, !selected, "a method picked for the round is not offered again");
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
  assert.equal((await run([], { auto_skills: false })).directory, false);
  const characters = openCharacters(f.home, "web-user");
  try {
    // Which methods a round may read is the catalog's to say, never a Character's list of actions (S-skill-catalog).
    const author = characters.service.create({ title: "Methods only", instructions: "Check the method.", host_tools: null, action_tools: [] });
    const { member_id } = characters.service.roles.addMember(projectId, author.character_id).current;
    const limited = await run([], { character: { kind: "project", member_id } });
    assert.deepEqual(limited.completed.skill_reads?.map(item => item.ref), [ref]);
    assert.equal(results.pop(), source);
  } finally { characters.close(); }
  await client.invoke(person, action(skillCatalogActions.setState), { scope: "project", install_id: ref.install_id, skill_id: ref.skill_id, state: "manual" });
  const manual = await run([], { quiet: true });
  assert.deepEqual([manual.directory, manual.listed], [true, false], "a manual Skill nobody chose is not listed");
  assert.equal(results.length, 2);
});
