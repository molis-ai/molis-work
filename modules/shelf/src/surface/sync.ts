import { openShelfReplica, createShelfSyncContent } from '../index.js';

/** The same owner document as normal Shelf actions. Discovery neither seeds a sample nor probes a runtime. */
export const shelfSyncDocument={
  content: createShelfSyncContent,
  open: openShelfReplica,
};
