/** Tests inspect Host log output, register synthetic Host ports, check local program state, and exercise socket authority directly through this entry. */
export { captureHostLog, type HostLogEntry } from "./host-log.js";
export { trackHostPort } from "./host-runtime.js";
export { PROGRAM_STOP_GRACE_MS, programRunning } from "./local-program.js";
export { bindSocketAuthority, type AuthoritySocket } from "./socket-authority.js";
