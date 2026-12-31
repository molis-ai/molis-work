import { ROLE_TEMPLATE_SCHEMA, parseCharacterTools, type CharacterTemplateAdoptionInput } from "@molis-ai/molis-work-contracts/modules/characters";
import { parseExactActionReferences } from "@molis-ai/molis-work-contracts/platform/actions";
import { pluginErrors, type PluginDeclarationProblem } from "@molis-ai/molis-work-contracts/platform/plugin";
import { quoted, validToken, isPluginUuid } from "./declaration-problems.js";
import { assertJson, isJsonObject } from "./json-schema.js";
import { textRefProblems, tryOwnedTextRef, type TextOwner } from "./ui/text-lookup.js";
import { BLUEPRINT_ANSWER, type Blueprint, type BlueprintProposal } from "@molis-ai/molis-work-contracts/platform/blueprints";
import type { TextRef } from "@molis-ai/molis-work-contracts/platform/ui";
import { SETTINGS_LAYERS } from "@molis-ai/molis-work-contracts/platform/settings";
import { isNonBlankText as isText } from "./json-value.js";
import { childPath } from "./ui/file-reader.js";

export type RoleTemplateInspectionOptions =
  | { readonly source: "draft" }
  | { readonly source: "package"; readonly owner: TextOwner };

const fields = ROLE_TEMPLATE_SCHEMA.properties;

/** Inspect declared content. For a package, pass the owner from its trusted Manifest. */
export function inspectRoleTemplate(value: unknown, options: RoleTemplateInspectionOptions): readonly PluginDeclarationProblem[] {
  if (!isJsonObject(value)) return [{ path: "$", reason: "A role template must be an object" }];
  if (options.source === "package" && !isPluginUuid(options.owner.owner)) {
    return [{ path: "$", reason: "Scene pack validation needs the caller to give the plugin UUID" }];
  }
  const problems = unexpectedFields(value, fields, "$");
  const { title, instructions, host_tools, action_tools, skills, materials, outputs, works_with } = value;
  if (typeof instructions !== "string") {
    problems.push({ path: "$.instructions", reason: "Role instructions must be a string" });
  }
  problems.push(...textProblems(title, "$.title", options));
  if (materials !== undefined) problems.push(...textProblems(materials, "$.materials", options));
  if (outputs !== undefined) problems.push(...textProblems(outputs, "$.outputs", options));
  problems.push(...inspectTools(host_tools, "$.host_tools", parseCharacterTools));
  problems.push(...inspectActionTools(action_tools));
  return [...problems, ...inspectSkills(skills), ...inspectCollaborators(works_with)];
}

/** Check a creation after action input validation and localization. The owner still verifies the confirmed choice and scope. */
export function inspectCharacterTemplateAdoption(input: CharacterTemplateAdoptionInput): readonly PluginDeclarationProblem[] {
  if (!("template" in input)) return [];
  const problems = inspectRoleTemplate(input.template, { source: "draft" });
  if (problems.length > 0) return problems.map(problem => ({ ...problem, path: `$.template${problem.path?.slice(1) ?? ""}` }));
  const title = input.template.title;
  if ("literal" in title && title.literal.trim().length > 0) return [];
  return [{ path: "$.template.title", reason: "Role title cannot be empty" }];
}

function unexpectedFields(value: Record<string, unknown>, allowed: Readonly<Record<string, unknown>>, path: string): PluginDeclarationProblem[] {
  return Object.keys(value).filter(key => !Object.hasOwn(allowed, key))
    .map(key => ({ path: `${path}.${key}`, reason: `Unknown field ${quoted(key)}` }));
}

export function textProblems(value: unknown, path: string, options: RoleTemplateInspectionOptions): PluginDeclarationProblem[] {
  if (options.source === "package") {
    const bound = tryOwnedTextRef(value, options.owner);
    if (bound && "key" in bound) return [];
  }
  const problems = textRefProblems(value, options.source === "package" ? { literal: false } : { key: false });
  if (problems.length > 0 || options.source === "draft") return problems.map(reason => ({ path, reason }));
  return [{ path, reason: "The key must use this pack's text prefix or the platform's shared common." }];
}

function inspectTools(value: unknown, path: string, parse: (value: unknown) => unknown): PluginDeclarationProblem[] {
  if (value === undefined || value === null) return [];
  try {
    parse(value);
    // The parsers bound the lists. JSON validation also refuses sparse arrays and objects with a custom prototype.
    assertJson(value, (_kind, reason) => { throw pluginErrors.declaration_invalid(reason, { key: "common.error.invalid" }); });
  } catch (error) {
    return [{ path, reason: error instanceof Error ? error.message : "Invalid tool list" }];
  }
  return [];
}

function inspectActionTools(value: unknown): PluginDeclarationProblem[] {
  const path = "$.action_tools";
  const problems = inspectTools(value, path, parseExactActionReferences);
  if (problems.length > 0 || !Array.isArray(value)) return problems;
  return value.flatMap((reference: unknown, index) => isJsonObject(reference)
    ? unexpectedFields(reference, fields.action_tools.items.properties, `${path}[${index}]`) : []);
}

function inspectSkills(value: unknown): PluginDeclarationProblem[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [{ path: "$.skills", reason: "Skill references must be an array" }];
  const skills: readonly unknown[] = value;
  const problems: PluginDeclarationProblem[] = [];
  for (const [index, skill] of skills.entries()) {
    const path = `$.skills[${index}]`;
    if (!isJsonObject(skill)) { problems.push({ path, reason: "A Skill reference must be an object" }); continue; }
    problems.push(...unexpectedFields(skill, fields.skills.items.properties, path));
    const source = skill.source;
    if (!isJsonObject(source) || source.kind !== "plugin" || typeof source.plugin_id !== "string" || !source.plugin_id.trim()) {
      problems.push({ path: `${path}.source`, reason: "source must be written as { kind: \"plugin\", plugin_id }, naming the plugin that provides this Skill" });
    } else problems.push(...unexpectedFields(source, fields.skills.items.properties.source.properties, `${path}.source`));
    if (!validToken(skill.skill_id)) problems.push({ path: `${path}.skill_id`, reason: "skill_id must be a Skill id that starts with a lowercase letter or digit" });
  }
  return problems;
}

function inspectCollaborators(value: unknown): PluginDeclarationProblem[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) return [{ path: "$.works_with", reason: "Collaborator role references must be an array" }];
  const ids: readonly unknown[] = value;
  const problems: PluginDeclarationProblem[] = [];
  const seen = new Set<string>();
  for (const [index, id] of ids.entries()) {
    const path = `$.works_with[${index}]`;
    if (typeof id !== "string" || id.trim().length === 0) problems.push({ path, reason: "A collaborator role id must be a non-empty string" });
    else if (seen.has(id)) problems.push({ path, reason: "Collaborator role id is repeated" });
    else seen.add(id);
  }
  return problems;
}

const purposeFields = ["audience", "work", "inputs", "outputs", "first_result"] as const;

const translatedRoleFields = ["title", "materials", "outputs", "instructions"] as const;

interface Inspection {
  readonly options: RoleTemplateInspectionOptions;
  readonly problems: PluginDeclarationProblem[];
  readonly translatable?: Set<string>;
}

/** Inspect a blueprint's content and internal references. A package's owner comes from its trusted Manifest. */
export function inspectBlueprint(value: unknown, options: RoleTemplateInspectionOptions): readonly PluginDeclarationProblem[] {
  return inspect(value, options);
}

export const blueprintFilePath = (locale?: string): string => locale === undefined ? "blueprint.json" : `blueprint.${locale}.json`;

/** Inspect each package file once. The caller supplies the locale names from the checked Manifest. */
export function inspectBlueprintLocales(
  defaultBlueprint: unknown,
  others: readonly { locale: string; blueprint: unknown }[],
  options: { owner: TextOwner },
): readonly PluginDeclarationProblem[] {
  const packageOptions = { source: "package", owner: options.owner } as const;
  const translatable = new Set<string>();
  const defaults = inspect(defaultBlueprint, packageOptions, translatable);
  const problems = inFile(blueprintFilePath(), defaults);
  for (const { locale, blueprint } of others) {
    const file = blueprintFilePath(locale);
    const translated = inspectBlueprint(blueprint, packageOptions);
    problems.push(...inFile(file, translated));
    if (defaults.length > 0 || translated.length > 0) continue;
    const path = firstDifference(defaultBlueprint, blueprint, "$", translatable);
    if (path !== undefined) problems.push({ path: `${file}:${path}`, reason: "A translation must have the same structure as the default scene pack" });
  }
  return problems;
}

/** A packaged scene in one language's own words, so what is previewed, adopted and kept no longer needs the package's dictionary. */
export function blueprintInWords(blueprint: Blueprint, say: (ref: TextRef) => string): Blueprint {
  const words = (ref: TextRef): TextRef => ({ literal: say(ref) });
  const { title, purpose, example_task: example, ask } = blueprint;
  // Said with its slot still open: the page fills it with what the person answers.
  const open = (ref: TextRef) => words("key" in ref ? { ...ref, args: [...ref.args ?? [], { name: BLUEPRINT_ANSWER.slice(1, -1), kind: "text", text: BLUEPRINT_ANSWER }] } : ref);
  const proposalInWords = (proposal: BlueprintProposal): BlueprintProposal => {
    if (proposal.kind === "plugin") return { ...proposal, name: words(proposal.name) };
    if (proposal.kind === "connection") return { ...proposal, purpose: words(proposal.purpose) };
    if (proposal.kind === "content") return { ...proposal, ...(proposal.kind_name && { kind_name: words(proposal.kind_name) }), ...(proposal.name && { name: words(proposal.name) }) };
    if (proposal.kind !== "role") return { ...proposal, ...(proposal.name && { name: words(proposal.name) }) };
    const { materials, outputs } = proposal.template;
    return { ...proposal, template: { ...proposal.template, title: words(proposal.template.title), ...(materials && { materials: words(materials) }), ...(outputs && { outputs: words(outputs) }) } };
  };
  return {
    title: words(title),
    parts: blueprint.parts.map(part => ({ ...part, proposal: proposalInWords(part.proposal) })),
    ...(purpose && { purpose: { audience: words(purpose.audience), work: words(purpose.work), inputs: words(purpose.inputs), outputs: words(purpose.outputs), first_result: words(purpose.first_result) } }),
    steps: blueprint.steps.map(step => ({ ...step, title: words(step.title) })),
    ...(example && { example_task: { ...example, title: words(example.title), input: words(example.input), result: { ...example.result, location: words(example.result.location) } } }),
    ...(blueprint.opening && { opening: blueprint.opening }),
    ...(blueprint.place && { place: blueprint.place }),
    ...(ask && { ask: { ...ask, prompt: words(ask.prompt), options: ask.options.map(words), title: open(ask.title), first_task: open(ask.first_task) } }),
  };
}

function inspect(value: unknown, options: RoleTemplateInspectionOptions, translatable?: Set<string>): PluginDeclarationProblem[] {
  if (options.source === "package" && !isPluginUuid(options.owner.owner)) {
    return [{ path: "$", reason: "Scene pack validation needs the caller to give the plugin ID" }];
  }
  const problems: PluginDeclarationProblem[] = [];
  const inspection = { options, problems, translatable };
  const blueprint = objectAt(value, "$", ["title", "parts", "purpose", "steps", "example_task", "opening", "place", "ask"], problems);
  if (!blueprint) return problems;

  inspectText(blueprint.title, "$.title", inspection);
  const parts = listAt(blueprint.parts, "$.parts", problems);
  if (parts?.length === 0) problems.push({ path: "$.parts", reason: "A scene pack needs at least one part" });
  for (const [index, part] of parts?.entries() ?? []) inspectPart(part, `$.parts[${index}]`, inspection);
  // What a package hands out has to say what it is for and show a first task; a person's own setup or draft may say neither.
  const whole = options.source === "package";
  const purpose = whole || blueprint.purpose !== undefined ? objectAt(blueprint.purpose, "$.purpose", purposeFields, problems) : undefined;
  if (purpose) {
    for (const field of purposeFields) inspectText(purpose[field], `$.purpose.${field}`, inspection);
  }
  const steps = listAt(blueprint.steps, "$.steps", problems);
  for (const [index, value] of steps?.entries() ?? []) {
    const path = `$.steps[${index}]`;
    const step = objectAt(value, path, ["step_id", "title", "part_ids"], problems);
    if (!step) continue;
    if (!isText(step.step_id)) problems.push({ path: `${path}.step_id`, reason: "A step id must be a non-empty string" });
    inspectText(step.title, `${path}.title`, inspection);
    inspectIds(step.part_ids, `${path}.part_ids`, problems);
  }
  if (whole || blueprint.example_task !== undefined) inspectExample(blueprint.example_task, inspection);
  if (blueprint.opening !== undefined) inspectOpening(blueprint.opening, "$.opening", problems);
  if (blueprint.place !== undefined && blueprint.place !== "personal") problems.push({ path: "$.place", reason: "place can only be personal; leave it out when a new project is created" });
  if (blueprint.ask !== undefined) inspectAsk(blueprint.ask, inspection);
  if (problems.length === 0) inspectReferences(value as Blueprint, inspection);
  return problems;
}

function inspectPart(value: unknown, path: string, inspection: Inspection): void {
  const { problems } = inspection;
  const part = objectAt(value, path, ["part_id", "required", "layer", "proposal"], problems);
  if (!part) return;
  if (!isText(part.part_id)) problems.push({ path: `${path}.part_id`, reason: "A part id must be a non-empty string" });
  if (typeof part.required !== "boolean") problems.push({ path: `${path}.required`, reason: "required must be a boolean" });
  if (!SETTINGS_LAYERS.some(layer => layer === part.layer)) {
    problems.push({ path: `${path}.layer`, reason: "layer must be project or personal" });
  }
  inspectProposal(part.proposal, `${path}.proposal`, inspection);
}

function inspectProposal(value: unknown, path: string, inspection: Inspection): void {
  const { problems } = inspection;
  if (!isJsonObject(value)) {
    problems.push({ path, reason: "A proposal must be an object" });
    return;
  }
  switch (value.kind) {
    case "plugin":
      inspectFields(value, path, ["kind", "plugin_uuid", "name", "put_away"], problems);
      if (value.put_away !== undefined && (value.put_away !== true || inspection.options.source !== "draft")) problems.push({ path: `${path}.put_away`, reason: "Only a draft made for one space can put a plugin away" });
      if (!isPluginUuid(value.plugin_uuid)) problems.push({ path: `${path}.plugin_uuid`, reason: "plugin_uuid must be a plugin UUID" });
      inspectText(value.name, `${path}.name`, inspection);
      break;
    case "skill": {
      inspectFields(value, path, ["kind", "skill", "state", "name"], problems);
      const skill = objectAt(value.skill, `${path}.skill`, ["pack", "skill_id"], problems);
      if (skill && !isPluginUuid(skill.pack)) problems.push({ path: `${path}.skill.pack`, reason: "pack must be a plugin UUID" });
      if (skill && !validToken(skill.skill_id)) problems.push({ path: `${path}.skill.skill_id`, reason: "skill_id must be a valid Skill id" });
      if (value.state !== "auto" && value.state !== "manual" && !(value.state === "off" && inspection.options.source === "draft")) problems.push({ path: `${path}.state`, reason: "state must be auto or manual" });
      if (value.name !== undefined) inspectText(value.name, `${path}.name`, inspection);
      break;
    }
    case "role":
      inspectFields(value, path, ["kind", "template"], problems);
      inspectTemplate(value.template, `${path}.template`, inspection);
      break;
    case "setting":
      inspectFields(value, path, ["kind", "key", "value", "name"], problems);
      if (value.name !== undefined) inspectText(value.name, `${path}.name`, inspection);
      if (!isText(value.key)) problems.push({ path: `${path}.key`, reason: "The setting key must be a non-empty string" });
      inspectJson(value.value, `${path}.value`, problems);
      break;
    case "connection":
      inspectFields(value, path, ["kind", "category", "purpose"], problems);
      if (!isText(value.category)) problems.push({ path: `${path}.category`, reason: "The connection category must be a non-empty string" });
      inspectText(value.purpose, `${path}.purpose`, inspection);
      break;
    case "content":
      inspectFields(value, path, ["kind", "type", "body", "kind_name", "name", "lines"], problems);
      for (const field of ["kind_name", "name"] as const) if (value[field] !== undefined) inspectText(value[field], `${path}.${field}`, inspection);
      if (value.lines !== undefined && !(Array.isArray(value.lines) && value.lines.every(line => typeof line === "string"))) problems.push({ path: `${path}.lines`, reason: "lines must be an array of strings" });
      inspection.translatable?.add(`${path}.lines`);
      if (!isBlueprintContentType(value.type)) problems.push({ path: `${path}.type`, reason: "The content type must be <owner>.<name>.v<positive integer>" });
      inspectJson(value.body, `${path}.body`, problems);
      inspection.translatable?.add(`${path}.body`);
      break;
    default:
      problems.push({ path: `${path}.kind`, reason: "Unknown proposal kind" });
  }
}

/** The same content type can be named by a proposal and by its adopter declaration. */
export function isBlueprintContentType(value: unknown): value is string {
  return typeof value === "string" && /^[a-z0-9][a-z0-9-]*\.[a-z0-9][a-z0-9-]*\.v[1-9][0-9]*$/u.test(value);
}

function inspectTemplate(value: unknown, path: string, inspection: Inspection): void {
  const { options, problems, translatable } = inspection;
  for (const problem of inspectRoleTemplate(value, options)) {
    problems.push({ ...problem, path: path + (problem.path?.slice(1) ?? "") });
  }
  if (translatable) for (const field of translatedRoleFields) translatable.add(`${path}.${field}`);
}

function inspectExample(value: unknown, inspection: Inspection): void {
  const path = "$.example_task", { problems } = inspection;
  const example = objectAt(value, path, ["title", "input", "step_ids", "result"], problems);
  if (!example) return;
  inspectText(example.title, `${path}.title`, inspection);
  inspectText(example.input, `${path}.input`, inspection);
  inspectIds(example.step_ids, `${path}.step_ids`, problems);
  const result = objectAt(example.result, `${path}.result`, ["part_id", "location"], problems);
  if (!result) return;
  if (!isText(result.part_id)) problems.push({ path: `${path}.result.part_id`, reason: "A result part id must be a non-empty string" });
  inspectText(result.location, `${path}.result.location`, inspection);
}

/** Panes by their plugins; whether the scene opens those plugins is for the page to see when it lays them out. */
function inspectOpening(value: unknown, path: string, problems: PluginDeclarationProblem[]): void {
  if (isJsonObject(value) && "direction" in value) {
    inspectFields(value, path, ["direction", "ratio", "panes"], problems);
    if (value.direction !== "row" && value.direction !== "column") problems.push({ path: `${path}.direction`, reason: "direction must be row or column" });
    if (typeof value.ratio !== "number" || !(value.ratio > 0 && value.ratio < 1)) problems.push({ path: `${path}.ratio`, reason: "ratio must be between 0 and 1" });
    if (!Array.isArray(value.panes) || value.panes.length !== 2) problems.push({ path: `${path}.panes`, reason: "A split must have exactly two panes" });
    else value.panes.forEach((pane: unknown, index) => inspectOpening(pane, `${path}.panes[${index}]`, problems));
    return;
  }
  const pane = objectAt(value, path, ["plugins", "shown"], problems);
  if (!pane) return;
  const plugins = listAt(pane.plugins, `${path}.plugins`, problems);
  if (plugins?.some(id => !isPluginUuid(id))) problems.push({ path: `${path}.plugins`, reason: "Name the plugins of a pane by plugin UUID" });
  if (pane.shown !== undefined && !plugins?.includes(pane.shown)) problems.push({ path: `${path}.shown`, reason: "shown must be a plugin of this pane" });
}

function inspectAsk(value: unknown, inspection: Inspection): void {
  const path = "$.ask", { problems } = inspection;
  const ask = objectAt(value, path, ["prompt", "options", "title", "first_task", "first_task_on_skip"], problems);
  if (!ask) return;
  if (ask.first_task_on_skip !== undefined && ask.first_task_on_skip !== "blank") {
    problems.push({ path: `${path}.first_task_on_skip`, reason: "Only blank can replace the example when the question is skipped" });
  }
  inspectText(ask.prompt, `${path}.prompt`, inspection);
  for (const [index, option] of listAt(ask.options, `${path}.options`, problems)?.entries() ?? []) inspectText(option, `${path}.options[${index}]`, inspection);
  for (const field of ["title", "first_task"] as const) {
    inspectText(ask[field], `${path}.${field}`, inspection);
    // A package's sentence is in its dictionary; one written here has to say where the answer goes.
    const { literal } = isJsonObject(ask[field]) ? ask[field] : {};
    if (typeof literal === "string" && !literal.includes(BLUEPRINT_ANSWER)) problems.push({ path: `${path}.${field}`, reason: `${BLUEPRINT_ANSWER} must say where the answer goes` });
  }
}

function inspectText(value: unknown, path: string, inspection: Inspection): void {
  const { options, problems, translatable } = inspection;
  translatable?.add(path);
  problems.push(...textProblems(value, path, options));
}

function inspectJson(value: unknown, path: string, problems: PluginDeclarationProblem[]): void {
  try { assertJson(value, (_kind, reason) => { throw pluginErrors.declaration_invalid(reason, { key: "common.error.invalid" }); }); }
  catch (error) { problems.push({ path, reason: error instanceof Error ? error.message : "A bounded JSON value is required" }); }
}

function objectAt(value: unknown, path: string, fields: readonly string[], problems: PluginDeclarationProblem[]): Record<string, unknown> | undefined {
  if (!isJsonObject(value)) {
    problems.push({ path, reason: "Must be an object" });
    return;
  }
  inspectFields(value, path, fields, problems);
  return value;
}

function inspectFields(value: Record<string, unknown>, path: string, fields: readonly string[], problems: PluginDeclarationProblem[]): void {
  for (const key of Object.keys(value)) {
    if (!fields.includes(key)) problems.push({ path: childPath(path, key), reason: `Unknown field ${quoted(key)}` });
  }
}

function listAt(value: unknown, path: string, problems: PluginDeclarationProblem[]): readonly unknown[] | undefined {
  if (!Array.isArray(value)) problems.push({ path, reason: "Must be an array" });
  else return value;
}

function inspectIds(value: unknown, path: string, problems: PluginDeclarationProblem[]): void {
  const ids = listAt(value, path, problems);
  for (const [index, id] of ids?.entries() ?? []) {
    if (!isText(id)) problems.push({ path: `${path}[${index}]`, reason: "A referenced id must be a non-empty string" });
  }
}

function inspectReferences(blueprint: Blueprint, { options, problems }: Inspection): void {
  const parts = new Map<string, Blueprint["parts"][number]>();
  for (const [index, part] of blueprint.parts.entries()) {
    if (parts.has(part.part_id)) problems.push({ path: `$.parts[${index}].part_id`, reason: "Part id is repeated" });
    else parts.set(part.part_id, part);
  }
  const steps = new Map<string, Blueprint["steps"][number]>();
  for (const [index, step] of blueprint.steps.entries()) {
    if (steps.has(step.step_id)) problems.push({ path: `$.steps[${index}].step_id`, reason: "Step id is repeated" });
    else steps.set(step.step_id, step);
    inspectIdReferences(step.part_ids, `$.steps[${index}].part_ids`, parts, problems);
  }
  const roleCount = [...parts.values()].filter(part => part.proposal.kind === "role").length;
  for (const [index, part] of blueprint.parts.entries()) {
    if (part.proposal.kind !== "role" || !part.proposal.template.works_with) continue;
    const path = `$.parts[${index}].proposal.template.works_with`;
    const collaborators = part.proposal.template.works_with;
    if (collaborators.length > roleCount - 1) problems.push({ path, reason: "There cannot be more collaborator references than other roles" });
    for (const [position, id] of collaborators.entries()) {
      const at = `${path}[${position}]`;
      if (id === part.part_id) problems.push({ path: at, reason: "A role cannot refer to itself" });
      else if (parts.get(id)?.proposal.kind !== "role") problems.push({ path: at, reason: "A collaborator reference must point to another role part" });
    }
  }
  if (!blueprint.example_task) return;
  const { step_ids, result } = blueprint.example_task;
  inspectIdReferences(step_ids, "$.example_task.step_ids", steps, problems);
  const resultKind = parts.get(result.part_id)?.proposal.kind;
  // A draft for a space the person has may only add a role; what a package hands out has to show where its first result appears.
  if (resultKind !== "plugin" && resultKind !== "content" && !(options.source === "draft" && resultKind === "role")) {
    problems.push({ path: "$.example_task.result.part_id", reason: "A result must point to an existing plugin or content part" });
  } else if (!step_ids.some(id => steps.get(id)?.part_ids.includes(result.part_id))) {
    problems.push({ path: "$.example_task.result.part_id", reason: "The steps chosen for the example task must reference the result part" });
  }
}

function inspectIdReferences(ids: readonly string[], path: string, target: ReadonlyMap<string, unknown>, problems: PluginDeclarationProblem[]): void {
  if (ids.length > target.size) problems.push({ path, reason: "There cannot be more references than items to refer to" });
  const seen = new Set<string>();
  for (const [index, id] of ids.entries()) {
    const at = `${path}[${index}]`;
    if (seen.has(id)) problems.push({ path: at, reason: "Referenced id is repeated" });
    else if (!target.has(id)) problems.push({ path: at, reason: "The referenced id was not found" });
    seen.add(id);
  }
}

function inFile(file: string, problems: readonly PluginDeclarationProblem[]): PluginDeclarationProblem[] {
  return problems.map(problem => ({ ...problem, path: `${file}:${problem.path ?? "$"}` }));
}

function firstDifference(base: unknown, other: unknown, path: string, translatable: ReadonlySet<string>): string | undefined {
  if (Object.is(base, other) || translatable.has(path)) return;
  if (Array.isArray(base) && Array.isArray(other)) {
    const length = Math.min(base.length, other.length);
    for (let index = 0; index < length; index++) {
      const difference = firstDifference(base[index], other[index], `${path}[${index}]`, translatable);
      if (difference !== undefined) return difference;
    }
    return base.length === other.length ? undefined : `${path}[${length}]`;
  }
  if (!isJsonObject(base) || !isJsonObject(other)) return path;
  for (const [key, value] of Object.entries(base)) {
    const field = childPath(path, key);
    if (!Object.hasOwn(other, key)) return field;
    const difference = firstDifference(value, other[key], field, translatable);
    if (difference !== undefined) return difference;
  }
  const added = Object.keys(other).find(key => !Object.hasOwn(base, key));
  return added === undefined ? undefined : childPath(path, added);
}
