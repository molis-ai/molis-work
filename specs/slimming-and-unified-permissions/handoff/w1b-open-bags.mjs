// Lists every place in an action's input schema (and a scene's event schema) that stripping keeps whole: a map, a free object, a $ref.
const repo = process.argv[2];
const { loadProduct } = await import(`${repo}/scripts/gates/action-contract-host.mjs`);
const product = await loadProduct();
const isRecord = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const rows = [];
const walk = (node, path, owner) => {
  if (!isRecord(node)) return;
  const object = node.type === "object" || isRecord(node.properties);
  if (object) {
    const why = node.additionalProperties !== undefined ? `additionalProperties=${JSON.stringify(node.additionalProperties).slice(0, 60)}`
      : Object.hasOwn(node, "patternProperties") ? "patternProperties" : Object.hasOwn(node, "$ref") ? "$ref"
      : !isRecord(node.properties) && !node.oneOf && !node.anyOf && !node.allOf ? "free object" : null;
    if (why) rows.push(`${owner}\t${path || "/"}\t${why}`);
  }
  if (isRecord(node.properties)) for (const [k, v] of Object.entries(node.properties)) walk(v, `${path}/${k}`, owner);
  if (isRecord(node.items)) walk(node.items, `${path}[]`, owner);
  for (const key of ["oneOf", "anyOf", "allOf"]) if (Array.isArray(node[key])) node[key].forEach((b, i) => walk(b, `${path}<${key}${i}>`, owner));
  if (isRecord(node.additionalProperties)) walk(node.additionalProperties, `${path}{*}`, owner);
};
for (const m of product.manifests) for (const a of m.actions ?? []) walk(a.action?.input_schema, "", `${a.capability_id}@${a.version}`);
for (const m of product.manifests) for (const s of m.action_scenes ?? []) walk(s.event_schema, "", `scene ${s.scene_id}@${s.version}`);
for (const v of product.hostViews) walk(v.action.input_schema, "", `${v.capability_id}@${v.version}`);
for (const s of product.hostScenes) walk(s.definition.event_schema, "", `scene ${s.definition.scene_id}@${s.definition.version}`);
console.log([...new Set(rows)].sort().join("\n"));
