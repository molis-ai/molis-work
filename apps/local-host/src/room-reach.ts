import { hostServiceEffect } from "./plugin-callers.js";

/** A permission with which something leaves the room: the network, an account of the person's, or another program on this computer. */
export const leavesRoom = (permission: string): boolean => {
  const effect = hostServiceEffect(permission);
  return effect === "exec" || effect === "external_send" || permission === "web_search:query" || permission === "local:network"
    || ["network.", "network:", "connector.", "connectors:"].some(prefix => permission.startsWith(prefix));
};

/** What a room gives nobody: what leaves it, and a look at this computer itself, which is the person's whatever Home asks. */
export const closedInRoom = (permission: string): boolean => leavesRoom(permission) || hostServiceEffect(permission) === "local_read";
