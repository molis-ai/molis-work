/** The serialized outline shared by the Node owner and its DOM program, without either environment's APIs. */
export interface SurfaceElementOutline {
  role: string; name: string; value: string; states: string[]; x: number; y: number; href: string;
}
export interface SurfaceOutline {
  path: string; title: string;
  /** The screen, and how wide the page is: a page wider than its screen runs past the right edge. */
  vw: number; vh: number; wide: number;
  sy: number; max: number;
  /** What a person could use here if it were not past the right edge of the screen. */
  outside: Array<{ role: string; name: string }>;
  elements: SurfaceElementOutline[]; text: string;
}
