/**
 * Local folder grants are now merged directly into the "Folders" group of the single
 * Settings › Permissions & Allowances page (`settings-authorizations.ts`, Decision 70 · U-line ③).
 * Empty exports remain here so the hub `page-assets.ts` and `scripts/settings.ts` compile untouched.
 */
export function renderLocalDirectorySection(): string {
  return "";
}

export const LOCAL_DIRECTORY_SETTINGS_STYLES = "";

export const LOCAL_DIRECTORY_SETTINGS_CLIENT_SCRIPT = "";
