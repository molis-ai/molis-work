/**
 * Neighbours make room and close up (specs/visual-ui-experience §drag-split「直接操纵与 FLIP」, §composer-mentions; VUX-16,
 * VUX-18, VUX-21): `window.molisReflow(list, change)` reads where each child of `list` is seen, runs `change`, and moves each
 * child that stayed from there to its new place with an inverted transform (First, Last, Invert, Play). A child that is new
 * (or was hidden) grows in, or comes in as `enter` says; one that went is gone at once and its neighbours close the gap. Children keep their elements, so focus and
 * selection stay. A change made while the last one is still moving starts from where things are seen, not where they were
 * going, so it never jumps or queues. Reduced motion (and still pages) only runs the change.
 */
import { motionCurve, motionDuration } from "@molis-ai/molis-work-plugin-sdk/browser";
import "../reflow.js";

const ID = "mw-reflow";
const still = () => document.documentElement.hasAttribute("data-craft-still") || matchMedia("(prefers-reduced-motion: reduce)").matches;

const GROW: Keyframe[] = [{ opacity: 0, transform: "scale(.94)" }, { opacity: 1, transform: "none" }];

const reflow = (list: Element, change: () => void, { enter = GROW }: { readonly enter?: Keyframe[] } = {}) => {
  if (still() || !list.isConnected) {
    change();
    return;
  }
  const el = list as HTMLElement;
  const beforeHeight = el.getBoundingClientRect().height;
  // Seen now, with any move still under way.
  const seen = new Map([...list.children].map((child) => [child, child.getBoundingClientRect()]));
  change();
  const afterHeight = el.getBoundingClientRect().height;
  const kids = [...list.children] as HTMLElement[];
  for (const child of kids) {
    for (const motion of child.getAnimations()) {
      if (motion.id === ID) {
        motion.cancel();
      }
    }
  }
  const duration = motionDuration();
  const easing = motionCurve();
  if (Math.abs(afterHeight - beforeHeight) > 2 && beforeHeight > 0 && afterHeight > 0) {
    for (const motion of el.getAnimations()) {
      if (motion.id === `${ID}-box`) {
        motion.cancel();
      }
    }
    el.animate([{ height: `${beforeHeight}px` }, { height: `${afterHeight}px` }], {
      duration,
      easing,
      id: `${ID}-box`,
    });
  }
  for (const child of kids) {
    // A child that was hidden had no place to come from: it comes in like a new one, not from the corner of the page.
    const was = seen.get(child);
    const now = child.getBoundingClientRect();
    if (!now.width && !now.height) continue;
    const frames = !was || (!was.width && !was.height)
      ? enter
      : was.left !== now.left || was.top !== now.top
        ? [{ transform: `translate(${was.left - now.left}px, ${was.top - now.top}px)` }, { transform: "none" }]
        : null;
    if (frames) {
      child.animate(frames, { duration, easing, id: ID });
    }
  }
};

window.molisReflow ??= reflow;
window.molisListTransition ??= window.molisReflow;
