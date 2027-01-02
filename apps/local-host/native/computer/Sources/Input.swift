import Cocoa
import ApplicationServices
import Carbon.HIToolbox

/// Mouse and keyboard on the person's behalf. Every pointer action checks, at the last moment, that the point still
/// belongs to the target app (a window or banner on top of it is not the app); every event is marked as this helper's;
/// and the person touching the mouse or keyboard while an action runs stops it between two events.
final class Input {
    static let shared = Input()

    private let source: CGEventSource? = {
        let source = CGEventSource(stateID: .privateState)
        source?.userData = SYNTHETIC_MARKER
        return source
    }()
    private let lock = NSLock()
    private var running = false
    private var touched = false
    private var disconnected = false
    private var didChange = false
    private var heldRelease: CGEvent?
    private var validateTarget: () throws -> Void = {}
    private let postEvent: (CGEvent) -> Void
    private let releaseEvent: (CGEvent, pid_t) -> Void
    private let validateEnvironment: () throws -> Void
    private let readWindow: (pid_t) -> WindowTarget?
    private let probePoint: (CGPoint) -> [String: Any]
    private let prepareFile: (pid_t, String) throws -> () throws -> [String: Any]
    /// When this helper last posted an event (seconds since 1970): local-host refuses an approval answered right after it.
    private(set) var lastSynthetic: Double = 0

    init(postEvent: @escaping (CGEvent) -> Void = { $0.post(tap: .cghidEventTap) },
         releaseEvent: @escaping (CGEvent, pid_t) -> Void = { $0.postToPid($1) },
         validateEnvironment: @escaping () throws -> Void = { try Presence.shared.assertInputReady() },
         readWindow: @escaping (pid_t) -> WindowTarget? = { Observe.windowTarget($0) },
         probePoint: @escaping (CGPoint) -> [String: Any] = Observe.probe,
         prepareFile: @escaping (pid_t, String) throws -> () throws -> [String: Any] = Observe.prepareFileDelivery) {
        self.postEvent = postEvent
        self.releaseEvent = releaseEvent
        self.validateEnvironment = validateEnvironment
        self.readWindow = readWindow
        self.probePoint = probePoint
        self.prepareFile = prepareFile
    }

    func personTouched() {
        lock.lock(); if running { touched = true }; lock.unlock()
    }

    func disconnect() { lock.lock(); disconnected = true; lock.unlock() }

    func perform<T>(_ pid: pid_t, validateTarget: @escaping () throws -> Void = {}, canRelease: () -> Bool = { true }, _ body: () throws -> T) throws -> T {
        lock.lock()
        if disconnected { lock.unlock(); throw HelperError("helper.closed", "Helper connection closed", partial: false) }
        didChange = false; running = true; touched = false; self.validateTarget = validateTarget
        lock.unlock()
        defer {
            // A failed checkpoint must still pair our own down event. Never send text, commands or a click to a new app.
            if heldRelease != nil, canRelease() { releaseHeld(pid) }
            heldRelease = nil
            lock.lock(); running = false; self.validateTarget = {}; lock.unlock()
        }
        do { try validateTarget(); return try body() }
        catch let error as HelperError { throw HelperError(error.code, error.message, partial: error.partial ?? didChange, detail: error.detail) }
    }

    private func checkLocked() throws {
        if disconnected { throw HelperError("helper.closed", "Helper connection closed") }
        if touched { throw HelperError("person.present", "The person used the mouse or keyboard; stopped mid-step") }
    }

    func checkpoint() throws { lock.lock(); defer { lock.unlock() }; try checkLocked() }

    private func releaseHeld(_ pid: pid_t) {
        guard let release = heldRelease else { return }
        heldRelease = nil
        release.flags = []
        release.setIntegerValueField(.eventSourceUserData, value: SYNTHETIC_MARKER)
        releaseEvent(release, pid)
        lastSynthetic = Date().timeIntervalSince1970
    }

    /// A key such as Tab can move focus on key-down. Only its already-held key can be released to the original process.
    func releaseKey(_ pid: pid_t, canRelease: () -> Bool) throws {
        try checkpoint()
        guard heldRelease?.type == .keyUp, canRelease() else { throw HelperError("window.changed", "Cannot release the held key to the original process") }
        lock.lock(); defer { lock.unlock() }
        try checkLocked()
        try validateEnvironment()
        releaseHeld(pid)
    }

    /// Closing and actual input share this boundary; a queued request cannot revive after EOF.
    func commit<T>(check: () throws -> Void = {}, _ effect: () throws -> T) throws -> T {
        // AX reads may wait on the app. Keep the monitor and EOF free to invalidate while they run.
        try checkpoint()
        try check()
        try validateTarget()
        lock.lock(); defer { lock.unlock() }
        try checkLocked()
        try validateEnvironment()
        didChange = true
        return try effect()
    }

    /// `flags` are always set: an event source remembers the last modifiers it posted, so a Cmd chord would otherwise
    /// turn the next typed character into a shortcut and the next click into a Cmd-click (seen on a real Mac).
    func post(_ event: CGEvent?, flags: CGEventFlags = [], check: () throws -> Void = {}) throws {
        guard let event else { throw HelperError("helper.failed", "cannot create event") }
        try checkpoint()
        let paired: CGEvent?
        switch event.type {
        case .keyDown:
            paired = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(event.getIntegerValueField(.keyboardEventKeycode)), keyDown: false)
        case .leftMouseDown, .rightMouseDown, .otherMouseDown:
            let button: CGMouseButton = event.type == .leftMouseDown ? .left : event.type == .rightMouseDown ? .right : .center
            let up: CGEventType = event.type == .leftMouseDown ? .leftMouseUp : event.type == .rightMouseDown ? .rightMouseUp : .otherMouseUp
            paired = CGEvent(mouseEventSource: source, mouseType: up, mouseCursorPosition: CGPoint(x: -1, y: -1), mouseButton: button)
            paired?.setIntegerValueField(.mouseEventClickState, value: 0)
        default: paired = nil
        }
        if [.keyDown, .leftMouseDown, .rightMouseDown, .otherMouseDown].contains(event.type), paired == nil {
            throw HelperError("helper.failed", "cannot create paired release event")
        }
        event.flags = flags
        event.setIntegerValueField(.eventSourceUserData, value: SYNTHETIC_MARKER)
        try commit(check: check) { postEvent(event) }
        if let paired { heldRelease = paired }
        if [.keyUp, .leftMouseUp, .rightMouseUp, .otherMouseUp].contains(event.type) { heldRelease = nil }
        lastSynthetic = Date().timeIntervalSince1970
    }

    private func pause(_ seconds: Double) throws {
        usleep(useconds_t(seconds * 1_000_000))
        try checkpoint()
    }

    // MARK: Front app

    func activate(_ pid: pid_t) throws {
        guard let app = NSRunningApplication(processIdentifier: pid), !app.isTerminated else { throw HelperError("app.gone", "Application has exited") }
        if AX.frontmostPid() == pid { return }
        if app.isHidden { _ = try commit { app.unhide() } }
        _ = try commit { AXUIElementSetAttributeValue(AX.app(pid), kAXFrontmostAttribute as CFString, kCFBooleanTrue) }
        if waitFront(pid, 1.0) { try checkpoint(); return }
        _ = try commit { app.activate(options: [.activateAllWindows]) }
        if waitFront(pid, 1.5) { try checkpoint(); return }
        throw HelperError("app.not_front", "Could not bring \"\(app.localizedName ?? "the application")\" to the front")
    }

    private func front(_ pid: pid_t) throws {
        guard AX.frontmostPid() == pid else { throw HelperError("window.changed", "Original application is no longer frontmost; observe again") }
    }

    private func waitFront(_ pid: pid_t, _ seconds: Double) -> Bool {
        let until = Date().addingTimeInterval(seconds)
        while Date() < until {
            if AX.frontmostPid() == pid { usleep(120_000); return true }
            usleep(50_000)
        }
        return false
    }

    /// Launch-time self PIDs passed by local-host (`--self-pids`) so LaunchServices-spawned helpers still know local-host & Desktop PIDs (C-07).
    static var launchSelfPids: Set<Int> = []

    static func parsePidList(_ raw: String) -> Set<Int> {
        var pids: Set<Int> = []
        for part in raw.split(whereSeparator: { $0 == "," || $0 == ";" || $0.isWhitespace }) {
            if let parsed = Int(part), parsed > 0 { pids.insert(parsed) }
        }
        return pids
    }

    /// Real OS PIDs belonging to Molis Work itself (this helper, its parent local-host, launch args, env desktop PIDs, and request-supplied self_pids).
    static func selfPids(from params: [String: Any]? = nil) -> Set<Int> {
        var pids: Set<Int> = [Int(ProcessInfo.processInfo.processIdentifier)]
        let parent = Int(getppid())
        if parent > 1 { pids.insert(parent) }
        pids.formUnion(launchSelfPids)
        for key in ["MOLIS_WORK_DESKTOP_PID", "MOLIS_WORK_SELF_PIDS"] {
            if let raw = ProcessInfo.processInfo.environment[key] {
                pids.formUnion(parsePidList(raw))
            }
        }
        if let list = params?["self_pids"] as? [Any] {
            for item in list {
                if let n = item as? Int, n > 0 { pids.insert(n) }
                else if let n = item as? NSNumber, n.intValue > 0 { pids.insert(n.intValue) }
            }
        }
        return pids
    }

    static func isMolisProcess(_ pid: Int, selfPids: Set<Int>) -> Bool {
        guard pid > 0 else { return false }
        if selfPids.contains(pid) { return true }
        if let id = NSRunningApplication(processIdentifier: pid_t(pid))?.bundleIdentifier,
           id == "com.molis.work" || id.hasPrefix("com.molis.work.") {
            return true
        }
        return false
    }

    /// The point must be on the target app: the topmost window there is its own, and so is the element there.
    /// Molis Work's own OS processes and bundle ID are always refused regardless of window title (C-07).
    func land(_ point: CGPoint, _ target: WindowTarget, control: String? = nil, selfPids: Set<Int> = Input.selfPids()) throws {
        let probe = probePoint(point)
        let window = probe["window"] as? [String: Any] ?? [:]
        let element = probe["element"] as? [String: Any] ?? [:]
        let owner = window["pid"] as? Int ?? 0
        if Input.isMolisProcess(owner, selfPids: selfPids) {
            throw HelperError("landing.covered", "Landing point is on a Molis Work window: the assistant cannot interact with its own approval controls")
        }
        if let hit = element["pid"] as? Int, Input.isMolisProcess(hit, selfPids: selfPids) {
            throw HelperError("landing.covered", "Landing point is on a Molis Work window: the assistant cannot interact with its own approval controls")
        }
        if owner != Int(target.pid) || window["id"] as? Int != target.windowId {
            let name = (window["owner"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "another application"
            throw HelperError("landing.covered", "Landing point is not on the target application: covered by \"\(name)\"")
        }
        if let hit = element["pid"] as? Int, hit != Int(target.pid) {
            throw HelperError("landing.covered", "Landing point is not on the target application: the control belongs to another application")
        }
        if let control, element["fingerprint"] as? String != control {
            throw HelperError("window.changed", "Control at the landing point changed; observe again")
        }
    }

    private func point(_ params: [String: Any], _ name: String = "point") throws -> CGPoint { try params.point(name) }

    func withWindow<T>(_ params: [String: Any], focus: Bool = false, _ body: (WindowTarget) throws -> T) throws -> T {
        let pid = try params.int32("pid")
        let selfPids = Input.selfPids(from: params)
        let target: WindowTarget
        do {
            target = try params.originalWindow()
            guard target.pid == pid else { throw HelperError("window.changed", "Target process does not match the observed window") }
        } catch let error as HelperError {
            throw HelperError(error.code, error.message, partial: false, detail: error.detail)
        }
        let read: (pid_t) -> WindowTarget? = { p in
            guard let live = self.readWindow(p) else { return nil }
            if live.forbidden || !Input.isMolisProcess(Int(live.pid), selfPids: selfPids) { return live }
            return WindowTarget(bundleId: live.bundleId, pid: live.pid, launchTime: live.launchTime, windowId: live.windowId,
                                frame: live.frame, titleHash: live.titleHash, focus: live.focus, documentHash: live.documentHash, forbidden: true)
        }
        return try perform(pid, validateTarget: { try target.check(focus: focus, read: read) }, canRelease: target.processStillRunning) {
            try body(target)
        }
    }

    func openApp(_ params: [String: Any]) throws -> [String: Any] {
        let bundleId = try params.string("bundle_id")
        let selfPids = Input.selfPids(from: params)
        let validate: WindowTarget?
        do { validate = try params.originalWindowOrNone() }
        catch let error as HelperError { throw HelperError(error.code, error.message, partial: false, detail: error.detail) }
        return try perform(0, validateTarget: { try validate?.check(read: { Observe.windowTarget($0, selfPids: selfPids) }) }) {
            try Observe.openApp(bundleId, params: params)
        }
    }

    func giveFile(_ params: [String: Any]) throws -> [String: Any] {
        try withWindow(params) { target in
            let path = try params.string("path")
            let send = try prepareFile(target.pid, path)
            return try commit { try send() }
        }
    }

    // MARK: Pointer

    func pointer(_ params: [String: Any]) throws -> [String: Any] {
        let pid = try params.int32("pid")
        let at = try point(params)
        let button = (params["button"] as? String) ?? "left"
        let clicks = max(1, min(3, params.optionalInt("clicks") ?? 1))
        let control = try params["expected_control"].map { _ in try params.string("expected_control") }
        let selfPids = Input.selfPids(from: params)
        return try withWindow(params) { target in
            let landing = { try self.land(at, target, control: control, selfPids: selfPids) }
            try activate(pid)
            try landing()
            let (down, up, mouse): (CGEventType, CGEventType, CGMouseButton) = switch button {
            case "right": (.rightMouseDown, .rightMouseUp, .right)
            case "middle": (.otherMouseDown, .otherMouseUp, .center)
            default: (.leftMouseDown, .leftMouseUp, .left)
            }
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left), check: landing)
            try pause(0.05)
            for click in 1...clicks {
                let press = CGEvent(mouseEventSource: source, mouseType: down, mouseCursorPosition: at, mouseButton: mouse)
                press?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
                try post(press, check: landing)
                let release = CGEvent(mouseEventSource: source, mouseType: up, mouseCursorPosition: at, mouseButton: mouse)
                release?.setIntegerValueField(.mouseEventClickState, value: Int64(click))
                try post(release, check: landing)
                if click < clicks { usleep(60_000) }
            }
            try pause(0.25)
            return ["done": true]
        }
    }

    func hover(_ params: [String: Any]) throws -> [String: Any] {
        let at = try point(params)
        let selfPids = Input.selfPids(from: params)
        return try withWindow(params) { target in
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left),
                     check: { try land(at, target, selfPids: selfPids) })
            try pause(0.4)
            return ["done": true]
        }
    }

    func scroll(_ params: [String: Any]) throws -> [String: Any] {
        let at = try point(params)
        let dx = params.optionalDouble("dx") ?? 0, dy = params.optionalDouble("dy") ?? 0
        let selfPids = Input.selfPids(from: params)
        return try withWindow(params) { target in
            let landing = { try self.land(at, target, selfPids: selfPids) }
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: at, mouseButton: .left), check: landing)
            // A wheel turn of at most 60 points at a time, like a person's: some views ignore one huge delta.
            var leftX = dx, leftY = dy
            while abs(leftX) >= 1 || abs(leftY) >= 1 {
                let stepX = max(-60, min(60, leftX)), stepY = max(-60, min(60, leftY))
                // Positive dy reads "show what is further down"; the wheel's sign is the other way.
                try post(CGEvent(scrollWheelEvent2Source: source, units: .pixel, wheelCount: 2, wheel1: Int32(-stepY.rounded()), wheel2: Int32(-stepX.rounded()), wheel3: 0), check: landing)
                leftX -= stepX; leftY -= stepY
                usleep(16_000)
            }
            try pause(0.25)
            return ["done": true]
        }
    }

    func drag(_ params: [String: Any]) throws -> [String: Any] {
        let pid = try params.int32("pid")
        let from = try point(params, "from"), to = try point(params, "to")
        let selfPids = Input.selfPids(from: params)
        return try withWindow(params) { target in
            try activate(pid)
            let landing = { (point: CGPoint) in try self.front(pid); try self.land(point, target, selfPids: selfPids) }
            try landing(from)
            // Dropping onto another app hands it data: a drag stays inside the target app.
            try landing(to)
            try post(CGEvent(mouseEventSource: source, mouseType: .mouseMoved, mouseCursorPosition: from, mouseButton: .left), check: { try landing(from) })
            try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDown, mouseCursorPosition: from, mouseButton: .left), check: { try landing(from) })
            usleep(80_000)
            for step in 1...16 {
                let t = Double(step) / 16
                let at = CGPoint(x: from.x + (to.x - from.x) * t, y: from.y + (to.y - from.y) * t)
                try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseDragged, mouseCursorPosition: at, mouseButton: .left), check: { try landing(at) })
                usleep(20_000)
            }
            try post(CGEvent(mouseEventSource: source, mouseType: .leftMouseUp, mouseCursorPosition: to, mouseButton: .left), check: { try landing(to) })
            try pause(0.25)
            return ["done": true]
        }
    }

    // MARK: Keyboard

    static let keyCodes: [String: Int] = [
        "a": kVK_ANSI_A, "b": kVK_ANSI_B, "c": kVK_ANSI_C, "d": kVK_ANSI_D, "e": kVK_ANSI_E, "f": kVK_ANSI_F, "g": kVK_ANSI_G,
        "h": kVK_ANSI_H, "i": kVK_ANSI_I, "j": kVK_ANSI_J, "k": kVK_ANSI_K, "l": kVK_ANSI_L, "m": kVK_ANSI_M, "n": kVK_ANSI_N,
        "o": kVK_ANSI_O, "p": kVK_ANSI_P, "q": kVK_ANSI_Q, "r": kVK_ANSI_R, "s": kVK_ANSI_S, "t": kVK_ANSI_T, "u": kVK_ANSI_U,
        "v": kVK_ANSI_V, "w": kVK_ANSI_W, "x": kVK_ANSI_X, "y": kVK_ANSI_Y, "z": kVK_ANSI_Z,
        "0": kVK_ANSI_0, "1": kVK_ANSI_1, "2": kVK_ANSI_2, "3": kVK_ANSI_3, "4": kVK_ANSI_4, "5": kVK_ANSI_5, "6": kVK_ANSI_6,
        "7": kVK_ANSI_7, "8": kVK_ANSI_8, "9": kVK_ANSI_9,
        "-": kVK_ANSI_Minus, "=": kVK_ANSI_Equal, "[": kVK_ANSI_LeftBracket, "]": kVK_ANSI_RightBracket, "\\": kVK_ANSI_Backslash,
        ";": kVK_ANSI_Semicolon, "'": kVK_ANSI_Quote, ",": kVK_ANSI_Comma, ".": kVK_ANSI_Period, "/": kVK_ANSI_Slash, "`": kVK_ANSI_Grave,
        "return": kVK_Return, "enter": kVK_Return, "tab": kVK_Tab, "space": kVK_Space, "backspace": kVK_Delete, "delete": kVK_Delete,
        "forwarddelete": kVK_ForwardDelete, "escape": kVK_Escape, "esc": kVK_Escape, "left": kVK_LeftArrow, "right": kVK_RightArrow,
        "up": kVK_UpArrow, "down": kVK_DownArrow, "arrowleft": kVK_LeftArrow, "arrowright": kVK_RightArrow, "arrowup": kVK_UpArrow,
        "arrowdown": kVK_DownArrow, "home": kVK_Home, "end": kVK_End, "pageup": kVK_PageUp, "pagedown": kVK_PageDown,
        "f1": kVK_F1, "f2": kVK_F2, "f3": kVK_F3, "f4": kVK_F4, "f5": kVK_F5, "f6": kVK_F6, "f7": kVK_F7, "f8": kVK_F8,
        "f9": kVK_F9, "f10": kVK_F10, "f11": kVK_F11, "f12": kVK_F12,
    ]
    static let modifiers: [String: CGEventFlags] = [
        "cmd": .maskCommand, "command": .maskCommand, "meta": .maskCommand, "shift": .maskShift, "option": .maskAlternate,
        "alt": .maskAlternate, "control": .maskControl, "ctrl": .maskControl, "fn": .maskSecondaryFn,
    ]
    static let printable: Set<String> = Set("abcdefghijklmnopqrstuvwxyz0123456789-=[]\\;',./`".map(String.init)).union(["space"])

    /// One chord: modifiers plus one key, e.g. ["cmd", "s"]. "cmd+s" in one entry means the same.
    func key(_ params: [String: Any]) throws -> [String: Any] {
        let pid = try params.int32("pid")
        let parts = (params.optionalStrings("keys") ?? []).flatMap { $0.split(separator: "+").map { $0.trimmingCharacters(in: .whitespaces).lowercased() } }.filter { !$0.isEmpty }
        var flags: CGEventFlags = []
        var main: [String] = []
        for part in parts { if let flag = Input.modifiers[part] { flags.insert(flag) } else { main.append(part) } }
        guard main.count == 1, let code = Input.keyCodes[main[0]] else {
            throw HelperError("key.unknown", main.count > 1 ? "Press only one main key at a time (modifiers such as Cmd or Shift may be added)" : "Unknown key \"\(parts.joined(separator: "+"))\"")
        }
        return try withWindow(params, focus: true) { target in
            try activate(pid)
            // A character keyed into a password field is a password typed by the Assistant.
            let typesText = Input.printable.contains(main[0]) && !flags.contains(.maskCommand) && !flags.contains(.maskControl)
            let pastes = main[0] == "v" && (flags.contains(.maskCommand) || flags.contains(.maskControl))
            let check = {
                try self.front(pid)
                if typesText || pastes {
                    guard target.focus != nil else { throw HelperError("field.none", "Cannot verify the original input focus") }
                    try Observe.readOriginal(target) { _, _, field in
                        guard let field else { throw HelperError("field.none", "Cannot verify the original input focus") }
                        if AX.secure(field) { throw HelperError("field.password", "Focus is in a password field; refusing to enter input") }
                    }
                }
            }
            try check()
            let press = {
                try self.post(CGEvent(keyboardEventSource: self.source, virtualKey: CGKeyCode(code), keyDown: true), flags: flags, check: check)
                try self.releaseKey(pid, canRelease: target.processStillRunning)
            }
            // A printable key without Cmd or Ctrl would start a composition in an input method instead of reaching the app.
            if Input.printable.contains(main[0]) && !flags.contains(.maskCommand) && !flags.contains(.maskControl) { try withPlainKeyboard(press) } else { try press() }
            try pause(0.2)
            return ["done": true]
        }
    }

    /// Types text into the focused field of the target app, without the clipboard. Inserts through accessibility when
    /// the field takes it (no keyboard, so no input method in the way), else as Unicode key events.
    func text(_ params: [String: Any]) throws -> [String: Any] {
        let pid = try params.int32("pid")
        let body = try params.string("text")
        return try withWindow(params, focus: true) { target in
            guard target.focus != nil else { throw HelperError("field.none", "Cannot verify the original input focus") }
            try activate(pid)
            let focused = try Observe.readOriginal(target) { _, _, field in
                guard let field else { throw HelperError("field.none", "No focused input field in the target application") }
                return field
            }
            if AX.secure(focused) { throw HelperError("field.password", "Focus is in a password field; refusing to enter input") }
            var settable: DarwinBoolean = false
            AXUIElementIsAttributeSettable(focused, kAXSelectedTextAttribute as CFString, &settable)
            let check = {
                try self.front(pid)
                try Observe.readOriginal(target) { _, _, current in
                    guard let current, CFEqual(current, focused), !AX.secure(current) else { throw HelperError("field.none", "Original input focus changed") }
                }
            }
            if settable.boolValue && params.optionalBool("keys_only") != true {
                let before = AX.string(focused, kAXValueAttribute)
                guard try commit(check: check, { AXUIElementSetAttributeValue(focused, kAXSelectedTextAttribute as CFString, body as CFString) }) == .success else {
                    throw HelperError("input.text_failed", "Could not confirm that the input field accepted the text")
                }
                usleep(120_000)
                if let before, AX.string(focused, kAXValueAttribute) == before {
                    throw HelperError("input.text_failed", "Could not confirm that the input field accepted the text")
                }
                lastSynthetic = Date().timeIntervalSince1970
                return ["done": true, "via": "accessibility"]
            }
            try withPlainKeyboard { try typeLines(body, check: check) }
            try pause(0.2)
            return ["done": true, "via": "keys"]
        }
    }

    /// An input method (Pinyin, Sogou…) swallows synthetic key events: while this helper types, the keyboard is the
    /// plain ASCII-capable layout, and the person's input source is put back afterwards, also when the action stops.
    private func withPlainKeyboard<T>(_ body: () throws -> T) throws -> T {
        guard let current = TISCopyCurrentKeyboardInputSource()?.takeRetainedValue(),
              let plain = TISCopyCurrentASCIICapableKeyboardLayoutInputSource()?.takeRetainedValue() else { return try body() }
        let currentId = TISGetInputSourceProperty(current, kTISPropertyInputSourceID).map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String }
        let plainId = TISGetInputSourceProperty(plain, kTISPropertyInputSourceID).map { Unmanaged<CFString>.fromOpaque($0).takeUnretainedValue() as String }
        if currentId == plainId { return try body() }
        _ = try commit { TISSelectInputSource(plain) }
        usleep(80_000)
        defer { TISSelectInputSource(current) }
        return try body()
    }

    func typeLines(_ body: String, check: () throws -> Void) throws {
        for line in body.split(separator: "\n", omittingEmptySubsequences: false).enumerated() {
            if line.offset > 0 { try tap(kVK_Return, check: check) }
            var units = Array(line.element.utf16)[...]
            while !units.isEmpty {
                // Each CGEvent is decoded independently. Carry a trailing high surrogate into the next event.
                var count = min(16, units.count)
                if count < units.count && (0xD800...0xDBFF).contains(units[units.startIndex + count - 1]) { count -= 1 }
                let chunk = units.prefix(count)
                units = units.dropFirst(count)
                for down in [true, false] {
                    let event = CGEvent(keyboardEventSource: source, virtualKey: 0, keyDown: down)
                    chunk.withUnsafeBufferPointer { event?.keyboardSetUnicodeString(stringLength: chunk.count, unicodeString: $0.baseAddress) }
                    try post(event, check: check)
                }
                usleep(12_000)
            }
        }
    }

    private func tap(_ code: Int, check: () throws -> Void) throws {
        try post(CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: true), check: check)
        try post(CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(code), keyDown: false), check: check)
    }

    // MARK: Menus

    /// Chooses a menu item by its titles from the menu bar down, e.g. ["文件", "导出为 PDF…"]. Accessibility press, no pointer.
    func menu(_ params: [String: Any]) throws -> [String: Any] {
        let pid = try params.int32("pid")
        guard let path = params.optionalStrings("path"), !path.isEmpty else { throw HelperError("helper.bad_params", "path is required") }
        return try withWindow(params) { _ in
            try activate(pid)
            guard let bar = AX.element(AX.app(pid), kAXMenuBarAttribute) else { throw HelperError("menu.none", "Application has no menu bar") }
            var items = AX.elements(bar, kAXChildrenAttribute)
            var chosen: AXUIElement?
            for (depth, title) in path.enumerated() {
                guard let item = items.first(where: { Observe.menuTitle($0) == title }) else {
                    let available = Array(items.map(Observe.menuTitle).filter { !$0.isEmpty }.prefix(40))
                    throw HelperError(
                        "menu.missing",
                        "Menu item \"\(title)\" not found at level \(depth + 1); available: \(available.joined(separator: ", "))",
                        partial: false,
                        detail: ["title": title, "level": depth + 1, "available": available]
                    )
                }
                chosen = item
                items = AX.elements(item, kAXChildrenAttribute).flatMap { AX.elements($0, kAXChildrenAttribute) }
            }
            guard let chosen else { throw HelperError("menu.missing", "Menu item not found") }
            if (AX.copy(chosen, kAXEnabledAttribute) as? NSNumber)?.boolValue == false { throw HelperError("menu.disabled", "Menu item \"\(path.last!)\" is disabled") }
            try checkpoint()
            guard try commit(check: { try front(pid) }, { AXUIElementPerformAction(chosen, kAXPressAction as CFString) }) == .success else {
                throw HelperError("menu.failed", "Could not activate menu item \"\(path.last!)\"")
            }
            lastSynthetic = Date().timeIntervalSince1970
            try pause(0.3)
            return ["done": true]
        }
    }
}
