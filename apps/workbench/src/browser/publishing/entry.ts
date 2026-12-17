import { mountReferencePages } from "./reference.js";
import { openSent } from "./sent.js";
import { addPublishingStyles } from "./styles.js";
import { mountPublishWindow } from "./window.js";

const client = { mountPublishWindow, openSent, mountReferencePages };
export type PublishingClient = typeof client;
addPublishingStyles();
globalThis.molisWorkPublishing = client;
