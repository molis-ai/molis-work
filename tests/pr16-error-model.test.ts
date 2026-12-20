import assert from "node:assert/strict";
import test from "node:test";

import { ActionError, objectOrMissing } from "@molis-ai/molis-work-contracts/platform/actions";
import {
  isPluginEventError, isPluginWiringError, pluginErrors, pluginEventErrors, pluginWiringErrors,
} from "@molis-ai/molis-work-contracts/platform/plugin";
import { characterErrors, parseCharacterContent, parseCharacterTools } from "@molis-ai/molis-work-contracts/modules/characters";
import { attentionErrors } from "@molis-ai/molis-work-contracts/modules/attention-resumption";
import { projectGuidanceErrors } from "@molis-ai/molis-work-contracts/modules/project-guidance";
import { projectCatalogErrors } from "@molis-ai/molis-work-contracts/modules/projects";
import { connectorErrors } from "@molis-ai/molis-work-contracts/services/connector-host";
import { schedulerErrors } from "@molis-ai/molis-work-contracts/services/scheduler";
import { materialSourceErrors } from "@molis-ai/molis-work-contracts/services/materials";
import { parseSkillRefs } from "@molis-ai/molis-work-contracts/services/skills";
import { actionHttpStatus } from "@molis-ai/molis-work-plugin-sdk";

const words = { key: "common.error.invalid" } as const;

test("P1-20 S2C-03: the event bus and wiring refusals are ActionErrors of the one error model, with their words and kind", () => {
  const refusals: [ActionError, string, number][] = [
    [pluginEventErrors.event_type_not_owned("Event type is outside the publisher's namespace", words), "plugin.event_type_not_owned", 403],
    [pluginEventErrors.event_identity_invalid("Publisher is no longer current", words), "plugin.event_identity_invalid", 403],
    [pluginEventErrors.event_delivery_revoked("Delivery stopped", words), "plugin.event_delivery_revoked", 503],
    [pluginEventErrors.event_recovery_changed("Event changed during review", words), "plugin.event_recovery_changed", 409],
    [pluginEventErrors.event_payload_invalid("Event payload failed validation", words), "plugin.event_payload_invalid", 400],
    [pluginWiringErrors.port_type_mismatch("Input expects a, output provides b", words), "plugin.port_type_mismatch", 400],
    [pluginWiringErrors.port_unknown("Unknown input", words), "plugin.port_unknown", 400],
  ];
  for (const [error, code, status] of refusals) {
    assert.ok(error instanceof ActionError, code);
    assert.equal(error.code, code);
    assert.equal(error.text_key, "common.error.invalid", code);
    assert.equal(actionHttpStatus(error), status, code);
  }
  assert.equal(isPluginEventError(refusals[0]![0]), true);
  assert.equal(isPluginEventError(refusals[5]![0]), false, "a wiring refusal is not the event bus's");
  assert.equal(isPluginWiringError(refusals[5]![0]), true);
  assert.equal(isPluginWiringError(pluginErrors.grant_denied("Grant denied", words)), false, "another plugin.* code is neither");
  const lookalike = Object.assign(new Error("not ours"), { code: "plugin.port_unknown", text_key: "common.error.invalid" });
  assert.equal(isPluginWiringError(lookalike), false, "only an ActionError is recognized, never a patched Error");
});

test("P1-20 S2C-03: a reason that names denied, not found, conflict or unavailable answers with that kind, not a 400", () => {
  const cases: [ActionError, number][] = [
    [pluginErrors.grant_denied("Grant denied", words), 403],
    [pluginErrors.capability_denied("Capability denied", words), 403],
    [pluginErrors.in_process_denied("In-process denied", words), 403],
    [pluginErrors.storage_denied("Storage denied", words), 403],
    [pluginErrors.definition_conflict("Definition conflict", words), 409],
    [pluginErrors.id_namespace_conflict("Namespace conflict", words), 409],
    [pluginErrors.integration_declaration_conflict("Declaration conflict", words), 409],
    [pluginErrors.home_scope_unavailable("Home scope unavailable", words), 503],
    [attentionErrors.entry_not_found("Entry not found", words), 404],
    [characterErrors.not_found("Character not found", words), 404],
    [projectGuidanceErrors.not_found("Guidance not found", words), 404],
    [projectGuidanceErrors.proposal_not_found("Proposal not found", words), 404],
    [projectCatalogErrors.plugin_not_found("Plugin not found", words), 404],
    [projectCatalogErrors.workspace_membership_not_found("Membership not found", words), 404],
    [connectorErrors["connector.connection.not_found"]("Connection not found", words), 404],
    [schedulerErrors.job_not_found("Job not found", words), 404],
    [materialSourceErrors.unavailable("Source unavailable", words), 503],
    [materialSourceErrors.dns_unavailable("DNS unavailable", words), 503],
  ];
  for (const [error, status] of cases) assert.equal(actionHttpStatus(error), status, error.code);
  assert.equal(actionHttpStatus(characterErrors.invalid("Invalid", words)), 400, "a caller's mistake stays 400");
});

test("P1-20 S2C-03: character and Skill reference parsers refuse with a coded ActionError and dictionary words, never a bare Error", () => {
  const refused = (code: string, key: string) => (error: unknown) =>
    error instanceof ActionError && error.code === code && error.text_key === key && actionHttpStatus(error) === 400;
  assert.throws(() => parseCharacterContent(null), refused("characters.invalid", "common.error.invalid"));
  assert.throws(() => parseCharacterContent({ character_id: "c", title: " ", instructions: "" }), refused("characters.invalid", "common.error.invalid"));
  assert.throws(() => parseCharacterTools(["ask-user", "ask-user"]), refused("characters.invalid", "workbench.characters.error.tools-invalid"));
  assert.throws(() => parseSkillRefs("nope"), refused("actions.reference_invalid", "common.error.invalid"));
  const ref = { source: { kind: "plugin", plugin_id: "p" }, skill_id: "notes" };
  assert.throws(() => parseSkillRefs([ref, ref]), refused("actions.reference_invalid", "common.error.invalid"));
  assert.deepEqual(parseSkillRefs([ref]), [ref]);
});

test("P1-20 S2C-03: objectOrMissing reads a gone object by the failure's kind, never by the words of its code", () => {
  assert.equal(objectOrMissing(() => { throw new ActionError("pages.gone", "Page deleted", { kind: "not_found", text_key: "common.error.not-found" }); }), null);
  assert.equal(objectOrMissing(() => { throw new ActionError("actions.missing", "Missing", { text_key: "common.error.not-found" }); }), null,
    "a platform code's kind comes from the platform table");
  assert.throws(() => objectOrMissing(() => { throw new ActionError("sources.not_found", "Looks missing, is a caller mistake", { kind: "invalid", text_key: "common.error.invalid" }); }),
    { code: "sources.not_found" });
  assert.throws(() => objectOrMissing(() => { throw Object.assign(new Error("raw"), { code: "x.not_found" }); }), { message: "raw" });
  assert.deepEqual(objectOrMissing(() => ({ id: "kept" })), { id: "kept" });
});
