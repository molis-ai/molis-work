let declared: Readonly<Record<string, string>> = {};

/** The marks the integration packages declare for their services, installed by the Host. */
export function installConnectorMarks(marks: Readonly<Record<string, string>>): void {
  declared = marks;
}

/** A service's brand mark (an SVG's text), shown on a light surface in either theme; none for a service that has no mark. */
export function connectorMark(connectorId: string): string | undefined {
  return Object.hasOwn(declared, connectorId) ? declared[connectorId] : undefined;
}
