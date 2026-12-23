/** D6-01: the page itself never carries a desktop address; a native window adds the flag only while navigating. */
export function syncDetailsHref(origin: string, nativeDesktop: boolean): string {
  const href = new URL('/settings/sync', origin);
  if (nativeDesktop) href.searchParams.set('desktop', '1');
  return href.pathname + href.search;
}

/** Where a finished login reloads: the native window, or a legacy desktop address, keeps its flag while navigating. */
export function accountReloadHref(origin: string, search: string, nativeDesktop: boolean): string {
  const next = new URL('/', origin);
  if (nativeDesktop || new URLSearchParams(search).get('desktop') === '1') next.searchParams.set('desktop', '1');
  return next.pathname + next.search;
}
