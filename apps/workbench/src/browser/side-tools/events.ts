/** A panel can be restored or closed without an explicit target. */
export type SideShown<T = never> = CustomEvent<{ tab: string | null; open: boolean; target?: T | null; restore?: () => void }>;
