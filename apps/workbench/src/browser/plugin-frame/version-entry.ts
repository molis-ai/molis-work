import { VERSION_NOTICE_STYLES } from "../../styles/install-details.js";

// Loaded once into the shell document, when something is open about a version that took another's place.
const style = document.createElement("style");
style.textContent = VERSION_NOTICE_STYLES;
document.head.append(style);

export { dataOut } from "../data-out.js";
export { askGoBack } from "../go-back.js";
export { versionNotice } from "./version-notice.js";
