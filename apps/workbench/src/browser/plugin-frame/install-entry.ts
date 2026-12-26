import { PACKAGE_INSTALL_AREA_STYLES } from "../../styles/package-install-area.js";

// This module runs once in the shell document, never inside the plugin's document.
const style = document.createElement("style");
style.textContent = PACKAGE_INSTALL_AREA_STYLES;
document.head.append(style);

export { pagePackageInstall } from "./package-install.js";
