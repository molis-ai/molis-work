// Only a presentation bit crosses the sign-in boundary. The signed-in page owns its partitioned arrival state.
const openingKey = 'molis-work:login-opening';

export function rememberLoginOpening() {
  try { sessionStorage.setItem(openingKey, '1'); } catch { /* The original opening can play without storage. */ }
}

export function resumeLoginOpening() {
  if (window.top !== window) return;
  try {
    if (sessionStorage.getItem(openingKey) !== '1' || document.body.hasAttribute('data-account-entry')) return;
    sessionStorage.removeItem(openingKey);
    if (document.body.hasAttribute('data-arrival')) sessionStorage.setItem('molis-work:arrived', '1');
  } catch { /* This handoff never blocks navigation. */ }
}
