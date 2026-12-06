// The component board (`/__ui/catalog`, developer mode only): a development tool, not part of the product. It is built into `dist-board/`, which the
// package's `files` leave out, so no Home release, desktop payload or npm archive carries it; the Host imports this entry only in developer mode.
export { catalogBoardText } from "./board-text.js";
export { renderMolisWorkBarSpecimen, renderMolisWorkPrimitiveCatalog } from "./primitive-catalog.js";
export { renderEnvironmentSection, renderEnvironmentSpecimen } from "./environment-specimens.js";
export { parseConditionFrame, renderMolisWorkConditionsSpecimen } from "./condition-frame.js";
export { renderMolisWorkNavigationSpecimen } from "./navigation-specimens.js";
export { parseAssistantFrame, renderMolisWorkAssistantSpecimen, type AssistantFrameOptions } from "./assistant-board-frame.js";
export { assistantBoardSamples } from "./assistant-board-samples.js";
