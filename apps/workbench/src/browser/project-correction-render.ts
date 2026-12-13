import type { ActionSubject } from "@molis-ai/molis-work-contracts/platform/actions";
import type { SurfaceGroup, SurfaceItem } from "@molis-ai/molis-work-contracts/services/surface-composition";
import { escapeHtml as e, icon, renderButton, renderMenu, renderMenuItem, say, type PresentationFormValues } from "@molis-ai/molis-work-plugin-sdk/ui";
import type { SurfaceDisplayCorrection, SurfaceHomeDisplay } from "@molis-ai/molis-work-design-system";

type Control = NonNullable<PresentationFormValues["actions"]>[number];
export type CorrectionControls = Map<string, SurfaceDisplayCorrection>;
export type CorrectionRender = { controls: CorrectionControls; recovery?: ActionSubject; defaults?: boolean; headerOnly?: boolean; quiet?: boolean };
export const restoreObject = "surface-correction:restore";
export const restorePosition = "surface-correction:restore-position";
const CORRECTION_KEYS = {
  "confirm-reset": "workbench.surfaces.correct.confirm-reset",
  failed: "workbench.surfaces.correct.failed",
  card: "workbench.surfaces.correct.form.card",
  chip: "workbench.surfaces.correct.form.chip",
  peek: "workbench.surfaces.correct.form.peek",
  row: "workbench.surfaces.correct.form.row",
  pin: "workbench.surfaces.correct.pin",
  remove: "workbench.surfaces.correct.remove",
  removed: "workbench.surfaces.correct.removed",
  restore: "workbench.surfaces.correct.restore",
  "restore-position": "workbench.surfaces.correct.restore-position",
  saved: "workbench.surfaces.correct.saved",
  attention: "workbench.surfaces.correct.scope.attention",
  conversation: "workbench.surfaces.correct.scope.conversation",
  discussion: "workbench.surfaces.correct.scope.discussion",
  home: "workbench.surfaces.correct.scope.home",
  "plugin-slot": "workbench.surfaces.correct.scope.plugin-slot",
} as const;

type Position = NonNullable<SurfaceHomeDisplay["position"]>;
export const hasCorrectionScope = (position: Position | undefined): position is Position & { kind: keyof typeof CORRECTION_KEYS } =>
  !!position && Object.hasOwn(CORRECTION_KEYS, position.kind);

export const correctionText = (id: keyof typeof CORRECTION_KEYS) => say.text({ owner: "workbench", key: CORRECTION_KEYS[id] });

export function correctionMenu(items: readonly Control[], className = "") {
  if (!items.length) return "";
  const more = say.text({ owner: "workbench", key: "common.presentation.more" });
  return '<details class="mw-presentation__more ' + className + '"><summary aria-haspopup="menu" aria-label="' + e(more)
    + '" class="mw-btn mw-btn--ghost mw-btn--icon mw-btn--icon-only">' + icon("more") + "</summary>"
    + renderMenu({ items: items.map(({ key, label }) => renderMenuItem({ label, attrs: { "data-presentation-action": key } })).join("") }) + "</details>";
}

export function objectCorrections(data: SurfaceHomeDisplay, group: SurfaceGroup, item: SurfaceItem, controls?: CorrectionControls): Control[] {
  const position = data.position;
  if (!controls || !position?.forms.length || item.state !== "ok") return [];
  const choices: Control[] = [], subject = item.subject, expected_revision = data.corrections_revision;
  const add = (correction: SurfaceDisplayCorrection, label: keyof typeof CORRECTION_KEYS) => {
    const key = JSON.stringify(["surface-correction", item.owner_plugin_id, subject, correction.correction, correction.form]);
    controls.set(key, correction); choices.push({ key, label: correctionText(label) });
  };
  for (const form of position.forms) if (form !== item.form && position.forms.length > 1)
    add({ correction: "form", form, subject, expected_revision }, form);
  if (position.pin && group.kind !== "attention") add({ correction: "pin", subject, expected_revision }, "pin");
  add({ correction: "remove", subject, expected_revision }, "remove");
  if (expected_revision !== "0") add({ correction: "reset", subject, expected_revision }, "restore");
  return choices;
}

export function correctionHeader(data: SurfaceHomeDisplay, index: number, options: CorrectionRender | undefined) {
  const position = data.position;
  if (!options || !hasCorrectionScope(position) || !position.forms.length) return "";
  const { controls, recovery, defaults = true, headerOnly } = options, expected_revision = data.corrections_revision;
  const group = data.groups[index];
  const hasRows = !!group?.items.length;
  const settings = defaults && (hasRows || expected_revision !== "0" || position.kind === "home");
  if (!settings && !hasRows && !recovery) return "";
  if (settings) controls.set(restorePosition, { correction: "reset", expected_revision });
  if (recovery) controls.set(restoreObject, { correction: "reset", subject: recovery, expected_revision });
  if (headerOnly) return settings ? correctionMenu([{ key: restorePosition, label: correctionText("restore-position") }], "surface-correction-default") : "";
  // A page that says how it is ordered in its own headings (`quiet`) shows this line only once the person has changed something.
  if (options.quiet && expected_revision === "0" && !recovery) return "";
  const reason = options.quiet ? undefined : position.reasons?.[index] ?? data.reason;
  return '<div class="surface-correction-reason" data-surface-correction-reason><div>'
    + (reason ? '<p>' + say(reason) + '</p>' : "")
    + '<small>' + e(correctionText(position.kind)) + '</small></div>'
    + (settings ? correctionMenu([{ key: restorePosition, label: correctionText("restore-position") }], "surface-correction-default") : "")
    + (recovery ? '<div class="surface-correction-recovery" role="status">' + e(correctionText("removed")) + renderButton({
      label: correctionText("restore"), variant: "ghost", attrs: { "data-presentation-action": restoreObject },
    }) + '</div>' : "") + '</div>';
}
