export function applyScopes(scopes: { uiSkin: string; uiFont: string; uiMono: string }) {
  Object.assign(document.documentElement.dataset, scopes);
}
