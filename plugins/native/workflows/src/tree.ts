import type { WorkflowStep } from "./shape.js";

/**
 * Steps inside steps: a judge step can hold a list of steps for each way on (`JudgePath`), and those can judge again; a step done for each thing holds
 * the steps it does (`EachStep`). Here is how to walk, find and change them. Nothing here needs a runtime, so the page uses it too.
 */

type Steps = readonly WorkflowStep[];
const remembered = (walk: (steps: Steps) => Steps) => {
  const known = new WeakMap<Steps, Steps>();
  return (steps: Steps): Steps => { const found = known.get(steps) ?? walk(steps); known.set(steps, found); return found; };
};

/** The lists of steps a step holds: one for each of its paths, or what it does for each thing. */
export const listsIn = (step: WorkflowStep): readonly Steps[] => step.type === "judge" ? (step.paths ?? []).map(path => path.steps) : step.type === "each" ? [step.steps] : [];

/** Every step in the order they stand on the page, those inside a step right after it. */
export const flatSteps: (steps: Steps) => Steps = remembered(steps => steps.flatMap(step => [step, ...listsIn(step).flatMap(flatSteps)]));
/** The steps one run goes through, those of a path right after the judge step it belongs to. It keeps one state for each, in this order. What is done for each thing is that thing's own small run. */
export const laneSteps: (steps: Steps) => Steps = remembered(steps => steps.flatMap(step => [step, ...(step.type === "each" ? [] : listsIn(step).flatMap(laneSteps))]));

/** What the step at this place in a run's `steps` does. */
export const definitionAt = (run: { readonly definition: Steps }, index: number): WorkflowStep => laneSteps(run.definition)[index]!;

/**
 * The steps that have surely run when this one is reached, in order: those before it in its own list, then outwards the judge step it is on a path
 * of and those before that. What is inside another path is not among them: that path may not have been taken.
 */
export function stepsBefore(steps: Steps, id: string): Steps | undefined {
  for (const [index, step] of steps.entries()) {
    if (step.step_id === id) return steps.slice(0, index);
    for (const list of listsIn(step)) {
      const inside = stepsBefore(list, id);
      if (inside) return [...steps.slice(0, index + 1), ...inside];
    }
  }
  return undefined;
}

/** The lists a step stands in: its own, then outwards those that hold it. */
export function listsAround(steps: Steps, id: string): readonly Steps[] {
  if (steps.some(step => step.step_id === id)) return [steps];
  for (const list of steps.flatMap(listsIn)) {
    const inside = listsAround(list, id);
    if (inside.length) return [...inside, steps];
  }
  return [];
}

/** How a step is named by number: `3`, and `3.1` for the first step inside the third. The numbers go on from one path to the next, so each names one step. `first` is where this list begins. */
export function numberOf(steps: Steps, id: string, first = 1): string | undefined {
  for (const [index, step] of steps.entries()) {
    if (step.step_id === id) return String(first + index);
    let next = 1;
    for (const list of listsIn(step)) {
      const inside = numberOf(list, id, next);
      if (inside) return `${first + index}.${inside}`;
      next += list.length;
    }
  }
  return undefined;
}

/** The same steps with the list that holds `id` changed; without such a step, the very same steps. */
export function changeList(steps: Steps, id: string, change: (list: Steps, index: number) => Steps): Steps {
  const index = steps.findIndex(step => step.step_id === id);
  return index >= 0 ? change(steps, index) : inEveryPath(steps, list => changeList(list, id, change));
}

/** The same steps with the list of one path changed. */
export const changePath = (steps: Steps, pathId: string, change: (list: Steps) => Steps): Steps => {
  const mine = steps.some(step => step.type === "judge" && step.paths?.some(path => path.path_id === pathId));
  return mine ? steps.map(step => step.type === "judge" && step.paths ? { ...step, paths: step.paths.map(path => path.path_id === pathId ? { ...path, steps: change(path.steps) } : path) } : step)
    : inEveryPath(steps, list => changePath(list, pathId, change));
};

/** The list inside a step: of the path, or of the step done for each thing, that has this id. */
export const insideOf = (steps: Steps, id: string): Steps => flatSteps(steps).flatMap(step => step.type === "each" && step.step_id === id ? [step.steps] : step.type === "judge" ? (step.paths ?? []).filter(path => path.path_id === id).map(path => path.steps) : [])[0] ?? [];
/** The same steps with that list changed. */
export const changeInside = (steps: Steps, id: string, change: (list: Steps) => Steps): Steps => flatSteps(steps).some(step => step.type === "each" && step.step_id === id)
  ? changeOne(steps, id, step => step.type === "each" ? { ...step, steps: change(step.steps) } : step) : changePath(steps, id, change);

export const changeOne = (steps: Steps, id: string, change: (step: WorkflowStep) => WorkflowStep): Steps =>
  changeList(steps, id, (list, index) => list.map((step, at) => at === index ? change(step) : step));

/** The same change in every list a step holds. */
function inEveryPath(steps: Steps, change: (list: Steps) => Steps): Steps {
  let changed = false;
  const next = steps.map(step => {
    if (step.type === "each") { const list = change(step.steps); if (list === step.steps) return step; changed = true; return { ...step, steps: list }; }
    if (step.type !== "judge" || !step.paths) return step;
    const paths = step.paths.map(path => { const list = change(path.steps); return list === path.steps ? path : { ...path, steps: list }; });
    if (paths.every((path, index) => path === step.paths![index])) return step;
    changed = true;
    return { ...step, paths };
  });
  return changed ? next : steps;
}
