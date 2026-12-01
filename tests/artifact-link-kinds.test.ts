import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";
import { goalsManifest } from "@molis-ai/molis-work-plugin-goals";
import { parsePluginManifest } from "@molis-ai/molis-work-plugin-sdk";
import { artifactLinkKinds, artifactProducerSources, linkKindProblems } from "@molis-ai/molis-work-app-local-host";

// ac-artifacts A3, PG-077 (slices/ac-artifacts.md §3.5): the kinds of link from a Goal to a 成果 version are Goals' Manifest
// (`artifacts.links`), and the 成果库 reads them by kind. RAC-419 no literal in the library, RAC-420 the kinds come from the Manifest,
// RAC-421 a kind has one owner.

const sources = () => artifactProducerSources();

test("RAC-419: the 成果库 module and plugin source name no Goal link kind and no Goals module", () => {
  const code = (directory: string) => readdirSync(new URL(`../${directory}/`, import.meta.url)).filter(file => file.endsWith(".ts"))
    .map(file => [`${directory}/${file}`, readFileSync(new URL(`../${directory}/${file}`, import.meta.url), "utf8")] as const);
  const lines = [...code("modules/artifacts/src"), ...code("apps/workbench/src/artifacts")].flatMap(([file, text]) =>
    text.split("\n").map((line, index) => [file, index + 1, line] as const).filter(([, , line]) => !/^\s*(?:\/\/|\*|\/\*)/u.test(line)));
  const offenders = lines.filter(([, , line]) => /["'`]goal\.(?:input|output)|module\s*===\s*["']goals["']|GOAL_ROLES/u.test(line)).map(([file, number]) => `${file}:${number}`);
  assert.deepEqual(offenders, []);
});

test("RAC-420: the link kinds are the ones Goals' Manifest declares, each with Goals as its owner and Goals' surface to open on", () => {
  const kinds = artifactLinkKinds(sources());
  // The declaring Plugin rides along, so 「被谁引用」 lists each edge under the Plugin that owns its kind (BL-646).
  const goals = goalsManifest.plugin_uuid;
  // Batch 44 C6: an edge is matched on the plugin that declared its kind (its object end is that plugin's), not on a module name.
  assert.deepEqual([...kinds].map(([kind, value]) => [kind, value.role, value.proposal, value.surface, value.plugin_id, value.plugin_title]).sort(), [
    ["goal.input", "input", false, "goals", goals, "Goals"], ["goal.input.proposal", "input", true, "goals", goals, "Goals"],
    ["goal.output", "output", false, "goals", goals, "Goals"], ["goal.output.proposal", "output", true, "goals", goals, "Goals"],
  ]);
  assert.deepEqual(goalsManifest.artifacts.links?.map(link => link.kind).sort(), [...kinds.keys()].sort());
  assert.equal(artifactLinkKinds(sources().filter(source => source.plugin_id !== goalsManifest.plugin_uuid)).size, 0, "Goals absent: no kinds");
});

test("RAC-421: a second Plugin declaring a kind Goals owns is named as a problem; the same Plugin repeating itself is refused by the Manifest check", () => {
  const goals = sources().find(source => source.plugin_id === goalsManifest.plugin_uuid)!;
  const other = { plugin_id: "dff94cb6-ab95-4cf9-8225-8ec0cef6563a", name: "Other", surface: "other", actions: [], artifacts: { produces: [], consumes: [], links: [{ kind: "goal.input", role: "input" as const }] } };
  assert.deepEqual(linkKindProblems([goals]), []);
  assert.deepEqual(linkKindProblems([goals, other]), ["链接种类 goal.input 已由 1bb0edb2-133e-4ec8-a8aa-f6461b1ba891 声明，dff94cb6-ab95-4cf9-8225-8ec0cef6563a 不能再声明"]);
  assert.equal(artifactLinkKinds([goals, other]).get("goal.input")?.plugin_id, goalsManifest.plugin_uuid, "the first owner keeps the kind");
  const twice = structuredClone(goalsManifest);
  twice.artifacts.links = [...twice.artifacts.links!, { kind: "goal.input", role: "input" }];
  assert.throws(() => parsePluginManifest(twice), /声明了不止一次/);
  const bad = structuredClone(goalsManifest);
  bad.artifacts.links = [{ kind: "Goal Input", role: "input" }, { kind: "x.y", role: "sideways" as "input" }];
  assert.throws(() => parsePluginManifest(bad));
});
