/** Left and right edges of the profile at 2.6 unit intervals in the 360 × 225 drawing. */
const silhouette = [
  [128, 164], [120, 172], [112, 180], [107, 186], [103, 189], [99, 193], [96, 195], [93, 198],
  [90, 201], [88, 202], [86, 204], [84, 206], [82, 207], [81, 209], [79, 209], [78, 210],
  [77, 211], [76, 211], [75, 212], [74, 212], [73, 212], [72, 212], [72, 212], [71, 212],
  [71, 211], [70, 209], [70, 209], [70, 209], [70, 210], [70, 211], [70, 213], [70, 215],
  [70, 217], [70, 220], [70, 222], [71, 224], [71, 225], [72, 224], [73, 218], [74, 215],
  [75, 215], [76, 216], [77, 218], [79, 217], [80, 213], [82, 216], [83, 216], [85, 214],
  [87, 210], [88, 210], [91, 210], [92, 211], [95, 211], [97, 211], [99, 211], [101, 209],
  [102, 204], [104, 173], [106, 170], [107, 168], [109, 167], [110, 166], [111, 165], [112, 164],
  [112, 164], [113, 164], [113, 164], [113, 164], [113, 164], [113, 165], [112, 166], [112, 167],
  [111, 168],
] as const;
let drawing = 0;
const point = (...coords: number[]): string => coords.map(n => Math.round(n * 10) / 10).join(" ");

/** Fine strands arrive from the edge of the frame and run into the back of the head. */
function strands(id: string, turn: number, lift: number): string {
  let lines = "";
  for (let i = 0; i < 34; i++) {
    const f = i / 33, space = f - .5;
    const length = 374 + 67 * Math.sin(i * 3.7) + 80 * (1 - f);
    const y = 110 + space * 85, fold = 86 + lift * 36 - space * 21 + Math.sin(i * .32) * 6;
    const d = "M" + point(-length, y + 42 - 32 * turn)
      + "C" + point(-226, y + 65 - f * 86, -174, fold - 28 + 84 * space, -115 + 18 * space, fold)
      + "S" + point(-48, 87 + 86 * f + Math.sin(i * .4) * 14, 33, y)
      + "Q" + point(65, y - 18 + f * 22, 109, y);
    lines += `<path d="${d}" stroke-width="${i % 5 === 0 ? .68 : .44}" opacity="${(.22 + .29 * Math.cos(i * 1.1) ** 2).toFixed(2)}"/>`;
  }
  return `<defs><linearGradient id="${id}"><stop stop-color="currentColor" stop-opacity="0"/><stop offset=".63" stop-color="currentColor" stop-opacity=".62"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <g class="roles-strands" stroke="url(#${id})">${lines}</g>`;
}

/** The name bends the lines, never the outline. No text, identifying data or external assets in the SVG. */
export function portrait(name: string, large = false): string {
  let pattern = 113;
  for (const letter of name) pattern = (pattern * 33 + letter.codePointAt(0)!) % 524287;
  const phase = (pattern % 83) / 83, amplitude = ((pattern * 37) % 63) / 63;
  const turn = ((pattern * 47) % 81) / 81, lift = ((pattern * 7) % 91) / 91;
  const ink = "role-ink-" + (++drawing);
  let seed = pattern;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  let strokes = "";
  const dust = ["", "", "", ""];
  for (let row = 0; row < silhouette.length; row += large ? 1 : 3) {
    const [left, right] = silhouette[row]!, width = right - left;
    const y = 17.8 + row * 2.6, f = (y - 17) / 189, t = Math.sin(f * Math.PI), sweep = t * Math.min(1, width / 86);
    const first = y + Math.cos(f * 6 + phase * 4.5 + 1.4) * (.54 + amplitude) * t * 32;
    const second = y + Math.sin(f * 7.5 + turn * 4 + 1.7) * (47 + 25 * lift) * t;
    const x = left - sweep * 24 * (1 - .4 * Math.cos(2 * t + phase * 2));
    const bend = y + 16 * t * (phase - .5) + (f - .45) * 44 * sweep + (lift - .5) * 28 * sweep;
    const end = x - sweep * (36 + random() * 51), trail = bend + sweep * (Math.sin(f * 5 + lift * 3) * 20 + Math.cos(f * 9) * 18);
    const d = "M" + point(right, y) + "C" + point(right - width * .32, first, right - width * .6, second, x, bend)
      + "S" + point(end + sweep * 16, trail + sweep * 6, end, trail);
    const strength = (.68 + random() * .32) * (y > 191 ? .18 + .8 * (206 - y) / 15 : 1);
    strokes += `<path d="${d}" opacity="${strength.toFixed(2)}"/>`;
    // Round line caps form the dust. Four paths keep the full drawing small, none for a list row.
    if (large) for (let i = 0; i < 16; i++) {
      const dx = random() - .23;
      const dot = point(left - (dx * 114 + random() * 22) * t, y + (random() - .5) * t * 26 + (bend - y) * .6);
      const group = Math.floor(random() * 4);
      if (random() < .9 - dx * .6) dust[group] += "M" + dot + "h.1";
    }
  }
  const scatter = large ? dust.map((d, i) => `<path d="${d}" stroke="currentColor" stroke-width="${.6 + i * .43}" opacity=".46"/>`).join("") : "";
  return `<svg class="roles-portrait" viewBox="-39 0 360 225" fill="none" aria-hidden="true" focusable="false" stroke-linecap="round">
    <defs><linearGradient id="${ink}"><stop stop-color="currentColor" stop-opacity="0"/><stop offset=".23" stop-color="currentColor" stop-opacity=".08"/><stop offset=".76" stop-color="currentColor"/></linearGradient></defs>
    ${large ? strands(ink + "-trails", turn, lift) : ""}${scatter}<g stroke="url(#${ink})" stroke-width="${large ? 1.5 : 3.6}">${strokes}</g></svg>`;
}

/** A few loose lines on the empty page. The first profile appears only after choosing New role. */
export function firstLines(): string {
  const id = "role-lines-" + (++drawing);
  let lines = "";
  for (let i = 0; i < 14; i++) {
    const y = 12 + i * 1.9;
    lines += `<path d="M0 ${y} C64 ${y + 16} 69 ${-18 + i * 5} 124 ${18 + i * .5} S199 ${42 - i * 3} 238 ${16 + i * 1.6}"/>`;
  }
  return `<svg class="roles-first-lines" viewBox="0 0 238 50" fill="none" aria-hidden="true" focusable="false">
    <defs><linearGradient id="${id}"><stop stop-color="currentColor" stop-opacity="0"/><stop offset=".45" stop-color="currentColor"/><stop offset="1" stop-color="currentColor" stop-opacity="0"/></linearGradient></defs>
    <g stroke="url(#${id})" stroke-width=".85">${lines}</g></svg>`;
}

/** Focus and hover only change the picture. The default selector owns the actual choice. */
export class RoleRoster {
  private currentId = "";
  constructor(private readonly body: HTMLElement) {
    const preview = (event: Event) => {
      const row = event.target instanceof Element ? event.target.closest<HTMLElement>(".roles-index > .roles-row") : null;
      if (row && !row.classList.contains("is-previewed")) this.show(row);
    };
    body.addEventListener("focusin", preview);
    body.addEventListener("pointerover", preview);
  }

  refresh(): void {
    const rows = [...this.body.querySelectorAll<HTMLElement>(".roles-index > .roles-row")];
    const row = rows.find(item => item.classList.contains("is-flash")) ?? rows.find(item => item.id === this.currentId)
      ?? rows.find(item => item.hasAttribute("data-role-default")) ?? rows[0];
    if (row) this.show(row);
  }

  private show(row: HTMLElement): void {
    const picture = this.body.querySelector<HTMLElement>(".roles-study");
    const name = row.querySelector(".roles-name > span")?.textContent;
    if (!picture || !name) return;
    this.currentId = row.id;
    this.body.querySelector(".roles-index > .is-previewed")?.classList.remove("is-previewed");
    row.classList.add("is-previewed");
    picture.innerHTML = portrait(name, true);
  }
}
