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
    if (document.body.hasAttribute('data-arrival')) {
      sessionStorage.setItem('molis-work:arrived', document.body.dataset.onboardingMode === 'first_run' ? 'login' : '1');
    }
  } catch { /* This handoff never blocks navigation. */ }
}

/** Motion shared by the standalone login and the original opening. */
interface ArrivalMotion {
  EASE: string;
  still(): boolean;
  settleWordmark(mark: HTMLElement): void;
}

export async function expandLoginOpening(entry: HTMLElement) {
  const motion = (window as Window & { molisArrival?: ArrivalMotion }).molisArrival;
  const page = entry.closest<HTMLElement>('.login-page');
  const sheet = entry.closest<HTMLElement>('.login-layout');
  const mark = sheet?.querySelector<HTMLElement>('[data-wordmark]');
  if (!page || !sheet || !mark || !motion || motion.still() || document.hidden) return;

  // Verification has finished. Any interaction can skip the presentation without resubmitting.
  const listeners = new AbortController();
  const group: Animation[] = [];
  let skipped = false;
  const skip = () => {
    skipped = true;
    for (const animation of group) animation.finish();
  };
  for (const event of ['pointerdown', 'keydown', 'visibilitychange']) {
    document.addEventListener(event, skip, { signal: listeners.signal });
  }
  try {
    motion.settleWordmark(mark);
    const fade = { duration: 220, easing: motion.EASE, fill: 'forwards' } as const;
    const caption = sheet.querySelector('.opening-caption');
    const rule = sheet.querySelector('.login-rule');
    if (caption) group.push(caption.animate([{ opacity: 1 }, { opacity: 0 }], fade));
    if (rule) group.push(rule.animate([{ transform: 'none' }, { transform: 'scaleY(0)' }], fade));
    group.push(entry.animate([{ opacity: 1 }, { opacity: 0, transform: 'translateX(24px)' }], fade));
    await Promise.all(group.map(a => a.finished));

    const words = [...mark.querySelectorAll<HTMLElement>('.login-word')];
    const before = words.map(word => word.getBoundingClientRect());
    const frame = sheet.getBoundingClientRect();
    entry.hidden = true;
    page.classList.remove('login-page');
    sheet.classList.remove('login-layout', 'login-moving');
    page.dataset.screen = 'opening';
    sheet.scrollTop = 0;
    if (skipped) return;

    // Lay out the actual opening, including the space its bottom bar will occupy.
    const next = sheet.getBoundingClientRect();
    const after = words.map(word => word.getBoundingClientRect());
    const stacked = before.length === 2 && before[1]!.top >= before[0]!.bottom - 1;
    const timing = { duration: 840, easing: motion.EASE };
    const sy = frame.height / next.height;
    const stage = sheet.closest<HTMLElement>('.arrival-stage');
    if (stage) {
      stage.style.transformOrigin = '0 0';
      group.push(stage.animate([{ transform: `scaleY(${sy})` }, { transform: 'none' }], timing));
    }
    const glow = sheet.querySelector('.opening-glow');
    if (glow) group.push(glow.animate([{ opacity: 0 }, { opacity: getComputedStyle(glow).opacity }], timing));

    // Slide Work clear of the first line before lowering Molis. In a narrow window they
    // already share a baseline, so keep their progress identical throughout the move.
    words.forEach((word, i) => {
      const start = before[i]!, end = after[i]!;
      const x = start.left - end.left;
      const y = (start.top - frame.top) / sy - (end.top - next.top);
      const scale = start.width / end.width;
      const lower = stacked && i === 0;
      group.push(word.animate([
        { transform: `translate(${x}px, ${y}px) scale(${scale}, ${scale / sy})` },
        { transform: 'none' },
      ], lower ? { duration: 700, delay: 140, easing: 'cubic-bezier(.42,0,.16,1)', fill: 'backwards' } : timing));
    });
    await Promise.all(group.map(a => a.finished));
  } finally {
    listeners.abort();
  }
}
