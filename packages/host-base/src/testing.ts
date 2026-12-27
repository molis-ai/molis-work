/** Tests inspect Host log output, register synthetic Host ports, and exercise socket authority directly through this entry. */
export { captureHostLog, type HostLogEntry } from "./host-log.js";
export { trackHostPort } from "./host-runtime.js";
export { bindSocketAuthority, type AuthoritySocket } from "./socket-authority.js";
