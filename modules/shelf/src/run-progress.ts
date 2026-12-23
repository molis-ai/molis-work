import { AsyncLocalStorage } from "node:async_hooks";
import type { ShelfRunProgress } from "./contract.js";

/**
 * How far a run is, told to whoever started it from the page. A run goes through the Host's action service, which carries an input and a
 * control and no callback of Shelf's own, so the listener travels with the asynchronous call. A run nobody watches tells no one. Nothing
 * is stored: a page opened later sees the run, not its count.
 */
const watching = new AsyncLocalStorage<(progress: ShelfRunProgress) => void>();

export const withRunProgress = <Result>(told: (progress: ShelfRunProgress) => void, run: () => Result): Result => watching.run(told, run);
export const tellRunProgress = (progress: ShelfRunProgress): void => { watching.getStore()?.(progress); };
