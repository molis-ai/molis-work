/** JSON Schema is preserved at the boundary; providers must not invent output guarantees. */
export type ActionSchema = Readonly<Record<string, unknown>>;

/** Only visit schema positions. A property named title, literal values, defaults and examples are business data. */
export function actionSchemaForModel(schema: ActionSchema): ActionSchema {
  const result = structuredClone(schema);
  function visit(value: unknown): void {
    if (!value || typeof value !== "object") return;
    if (Array.isArray(value)) { value.forEach(visit); return; }
    const node = value as Record<string, unknown>;
    delete node.title;
    delete node.$comment;
    for (const key of ["properties", "patternProperties", "dependentSchemas", "dependencies", "$defs", "definitions"]) {
      const children = node[key];
      if (children && typeof children === "object") Object.values(children).forEach(visit);
    }
    for (const key of ["items", "prefixItems", "additionalItems", "unevaluatedItems", "additionalProperties", "unevaluatedProperties",
      "propertyNames", "contentSchema", "contains", "oneOf", "allOf", "anyOf", "not", "if", "then", "else"]) visit(node[key]);
  }
  visit(result);
  return result;
}
