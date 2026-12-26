/**
 * What a person's hand does between pressing selected words and pulling them away. Chrome on a Mac lifts words only when they have been held
 * for 0.15 s; pulled sooner, as DevTools can, the press starts a new selection there and nothing is dragged. Elsewhere it lifts them at once.
 */
export const holdWords = () => new Promise<void>(resolve => setTimeout(resolve, 200));
