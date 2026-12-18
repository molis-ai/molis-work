/** Recovery stays in the Host when an installed package cannot start. */
export const INSTALLED_PLUGIN_PAGE_CLASS = "installed-plugin-page";

export function renderMolisWorkInstalledPluginStylesheet(): string {
  return ".installed-plugin-page{display:block;max-width:980px;margin:0 auto 32px;padding:32px clamp(16px,5%,56px);background:var(--paper);min-height:calc(100vh - 56px);"
    + "border-radius:0 0 14px 14px;color:var(--ink);font:13px/1.65 var(--font);-webkit-font-smoothing:antialiased}.installed-plugin-page *{box-sizing:border-box}"
    + "html:has(> body > .installed-plugin-page),body:has(> .installed-plugin-page){margin:0;background:var(--canvas,var(--rail))}";
}
