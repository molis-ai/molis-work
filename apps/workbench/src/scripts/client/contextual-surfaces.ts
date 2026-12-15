import { sharedSurfaces } from "../../browser/contextual/surfaces.js";

/** The frame bootstrap also runs in documents without a workbench toolbar. */
export const CONTEXTUAL_SURFACES_SCRIPT = `(${sharedSurfaces.toString()})()`;
