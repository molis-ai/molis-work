# Molis Work Computer Helper

The process that actually looks at the screen and moves the mouse and keyboard when the personal assistant operates a macOS desktop app ([specs/archive/computer-use](../../../../specs/archive/computer-use/spec.md)). It makes no decisions: which app to look at and what to do is told by the desktop driver in local-host, and the Prologue policy and the person's approval come before it. At the last moment it refuses only what it can see is unsafe: a landing spot covered by another window, focus inside a password field, or the person's hand on the mouse or keyboard. It also reports the person's input, screen lock and system permissions.

## Shape

- A standalone `Molis Work Computer Helper.app` (bundle id `com.molis.work.computer-helper`, `LSUIElement`). local-host starts it through LaunchServices (`open -n -g`). It is its own responsible process: the Screen Recording, Accessibility and Input Monitoring grants are recorded under this name, whether local-host was started from the desktop app, a LaunchAgent or a terminal.
- It talks to local-host over a Unix socket that local-host opens, one JSON message per line. When the socket drops, it exits.
- It requires macOS 14 or later.

## Protocol

A request is `{"id", "op", "params"}`. A reply is `{"id", "ok": true, "result"}` or `{"id", "ok": false, "error": {"code", "message", "partial"?}}`. When an input fails after taking partial effect, the error carries `"partial": true`; check the original app first. Only when it is clear that nothing took effect does it report `false`; when the field is missing, the Host decides by the dispatch stage. Coordinates are always global screen points (origin at the top left, the same system as Accessibility and CGEvent).

| op | What it does |
| --- | --- |
| `status` | Version, the three permissions, screen lock / screen saver / display sleep / whether it is on the console, idle seconds, displays |
| `permissions.request` | Shows the system prompt and opens the matching pane in System Settings (`accessibility` / `screen_recording` / `input_monitoring`) |
| `apps.running`, `apps.installed` | The running apps, and the apps installed in the usual places (bundle id and name) |
| `app.open`, `app.state` | Opens an app or brings it to the front; the app's current windows, front window and pop-ups |
| `observe.tree`, `observe.screenshot`, `observe.menus` | The Accessibility tree of the front window (password values never leave the process); a screenshot of the target app only. A capture is refused with `capture.password`, and no image is returned, if before or after capturing the helper finds an intersection with a password field reported by the system. Controls that Accessibility does not report are outside this guarantee; menus |
| `probe.point`, `focused.field`, `document` | The topmost window and element at a point; the focused input field; the front window's file |
| `input.pointer`, `input.hover`, `input.scroll`, `input.drag` | Mouse; the landing spot is checked before injection |
| `input.key`, `input.text`, `input.menu` | Keyboard, text (inserted through Accessibility first), choosing by menu path |
| `file.give` | Hands a local file to that app to open |
| `monitor` | Turns monitoring of the person's input on or off |

Events (no `id`): `hello` (with a token), `status` (a permission or presence state changed), `input` (the person's mouse and keyboard; the helper's own events carry a mark and are not reported), `front`, `app_exit`, `watch_failed`.

## Build and signing

The helper is built automatically with the local-host build on macOS (`native/computer/build.mjs`; it does not sign again when the source has not changed). The output is in the ignored `bin/` folder and ships in the `files` of the local-host package. local-host finds it by the package location (the same as `native/materials`). To build it alone:

```bash
pnpm --filter @molis-ai/molis-work-app-local-host run computer:build
```

macOS records grants by signature. `MOLIS_HELPER_SIGNING_IDENTITY` names the certificate. If it is not set, the helper uses the local "Tauri Local Development" certificate when there is one; otherwise it signs ad hoc and warns: an ad-hoc signature changes with every build, so the grants are lost. Release signing and notarization are still open (BL-021, spec D08).
