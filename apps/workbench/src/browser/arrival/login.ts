interface Session {
  identity?: { userId: string; applicationId: string };
  ready: boolean;
  browserSessionTicket?: string;
}

export function bindLogin(failed: boolean) {
  const retry = document.querySelector<HTMLButtonElement>("[data-account-entry-retry]")!;
  retry.onclick = () => location.replace(location.pathname + location.search);
  if (failed) return;
  const status = document.querySelector<HTMLElement>("[data-account-entry-status]")!;
  const start = async () => {
    retry.hidden = true;
    try {
      if (document.documentElement.dataset.nativeDesktop === "true") {
        const state = await molisWorkRequest<Session>("/api/personal/status");
        if (state.identity && state.ready && state.browserSessionTicket) {
          // One protocol for both desktop entries: attach only when the WebView still lacks the same browser session.
          const browser = await molisWorkRequest<Session>("/api/personal/status?browser=1");
          if (
            browser.identity?.userId !== state.identity.userId ||
            browser.identity?.applicationId !== state.identity.applicationId
          ) {
            await molisWorkRequest("/api/personal/native-attach?ticket=" + encodeURIComponent(state.browserSessionTicket), {
              method: "POST",
              body: {},
            });
          }
          location.replace("/");
          return;
        }
      }
      const result = await molisWorkRequest<{ loginUrl: string }>("/api/personal/login", { control: true, body: {} });
      const url = new URL(result.loginUrl, location.origin);
      url.searchParams.set("accountEntry", "1");
      location.replace(url.href);
    } catch (error) {
      molisWorkRequest.show(status, error);
      retry.hidden = false;
    }
  };
  const open = () => (navigator.locks ? navigator.locks.request("molis-account-entry", start) : start());
  void open();
}
