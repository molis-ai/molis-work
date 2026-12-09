import ts from "typescript";
import { catalogEntries } from "./catalog-entries.mjs";

const property = (node, key) => node.properties.find(item => ts.isPropertyAssignment(item) && item.name.getText() === key)?.initializer;
const literal = node => node && ts.isStringLiteral(node) ? node.text : null;

/**
 * Each project's instances the project supervisor starts from the registration's factory (PG-067): the packages whose registration
 * gives a literal package name and factory export beside its `create`.
 */
export function projectRuntimePackages(snapshot) {
  const packages = new Set();
  for (const { file, object } of catalogEntries(snapshot)) {
    const name = literal(property(object, "package_name"));
    if (!name || !literal(property(object, "factory_export")) || !property(object, "create")) throw new Error(`${file}: a registration must declare package_name, factory_export and create`);
    packages.add(name);
  }
  return packages;
}
