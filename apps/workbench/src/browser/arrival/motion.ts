/** The arrival frame loads the design system's motion client before either page. */
export interface ArrivalMotion {
  still(): boolean;
  arrive(element: Element | null, frames: Keyframe[], options: KeyframeAnimationOptions): Animation | null;
  cascade(elements: Element[], options: { delay: number; step: number }): void;
  mountCaption(element: Element | null): void;
  typeWordmark(element: Element | null, options: { pace: "ritual" | "quick"; delay?: number; onDone?: () => void }): { skip(): void } | null;
  settleWordmark(element: Element | null): void;
  flyTo(from: Element, to: Element, options?: { duration: number }): Promise<unknown>;
}

declare global {
  interface Window {
    molisArrival?: ArrivalMotion;
  }
}
