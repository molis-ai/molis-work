/// <reference lib="dom" />
import { createTransfer } from "./transfer.js";

/**
 * The flight behind `molisCraft.transfer`, for the documents that draw flights: the workbench and the complete pages (its
 * place in `VISUAL_FOUNDATION_CLIENT_SCRIPT`). A plugin's frame and a side document load the craft layer without it, so there a
 * transfer only marks the place it reached; the shell draws flights above every frame.
 */
(globalThis as typeof globalThis & { __molisCraftTransferKernel?: typeof createTransfer }).__molisCraftTransferKernel = createTransfer;
