import assert from "node:assert/strict";
import test from "node:test";
import { createLocalHostWorkbenchRenderer } from "@molis-ai/molis-work-app-local-host";
import { desktopWorkbenchRendererPorts } from "@molis-ai/molis-work-app-desktop";

// DESIGN「Motion」: one keyframe for each kind of entrance, written once in the design system's styles/motion.ts, and one
// wash for something that has just landed. Pages and plugins animate with those names; none writes its own rise or fade.

const SHARED = ["craft-rise", "craft-fade-in", "craft-drop", "craft-rise-from-bar", "craft-landed"];
const css = () => createLocalHostWorkbenchRenderer(desktopWorkbenchRendererPorts).renderMolisWorkWorkbenchStylesheet();

test("an entrance is one of the shared keyframes, written once", () => {
  const sheet = css();
  for (const name of SHARED) assert.equal(sheet.split(`@keyframes ${name} {`).length - 1, 1, `${name} is in the Workbench sheet once`);
});

test("something that just landed carries the one wash, and it stays still under reduced motion", () => {
  const sheet = css();
  assert.match(sheet, /\[data-craft-new\]::after \{[^}]*animation: craft-landed/);
  assert.match(sheet, /prefers-reduced-motion: reduce\) \{ \[data-craft-new\]::after \{ animation: none; \} \}/);
});
