export interface SettingsPage {
  address(): URL;
  replace(next: URL, change?: { history: "replace" }): void;
  own?: boolean;
  saved?(kind: "connection" | "setup"): void;
  replaced?(before: HTMLElement, after: HTMLElement): void;
}

export interface ModelOptions {
  saved?(status: { first: boolean; ready: boolean }): void | Promise<void>;
}

export const ownPage: SettingsPage = {
  address: () => new URL(location.href),
  replace: (next) => history.replaceState(null, "", next),
  own: true,
};
