import AppKit
import ApplicationServices

/// Follows the NetEase Cloud Music now-playing strip through the Accessibility
/// API (the player is a Web-rendered UI, so MediaRemote / AppleScript / the
/// sandbox container are all blocked — see prototype docs/TRACK-METADATA.md).
///
/// Emits a track identity when the song changes; the resolver maps it to a
/// tonic so the typing solo plays in the key of whatever is on the radio.
final class NeteaseFollow {
    static let shared = NeteaseFollow()

    struct Track: Equatable {
        let title: String
        let artist: String
        let duration: Int?
        let isPlaying: Bool
    }

    /// Why the last playbar read failed. Surfaced in the menu / toasts so the
    /// user can tell "switched off" from "on but nothing detected".
    enum ReadStatus {
        case ok, noApp, noWindow, noPlaybar, noTitle, notTrusted
    }
    private static var statusLock = NSLock()
    private static var _lastStatus: ReadStatus = .noApp
    private static var _lastLogged: ReadStatus?
    static var lastStatus: ReadStatus {
        statusLock.lock(); defer { statusLock.unlock() }
        return _lastStatus
    }
    private static func setStatus(_ status: ReadStatus) {
        statusLock.lock()
        _lastStatus = status
        let changed = _lastLogged != status
        if changed { _lastLogged = status }
        statusLock.unlock()
        if changed {
            NSLog("[GuitarPuppy][Netease] read status: \(status)")
            UserDefaults.standard.set("\(status)", forKey: "PuppyGuitarist.Follow.LastStatus")
        }
    }

    private static let playerBundleID = "com.netease.163music"
    private static let pollInterval: TimeInterval = 2.0

    private var timer: Timer?
    private let lock = NSLock()
    private var lastSignature = ""
    private(set) var isFollowing = false

    /// Fires on the main thread whenever the track changes while following.
    /// nil means playback stopped or the player closed.
    var onTrackChanged: ((Track?) -> Void)?

    private init() {}

    var isAvailable: Bool {
        NSRunningApplication.runningApplications(withBundleIdentifier: Self.playerBundleID).first != nil
    }

    func start() {
        lock.lock()
        if isFollowing { lock.unlock(); return }
        isFollowing = true
        lock.unlock()
        timer = Timer.scheduledTimer(withTimeInterval: Self.pollInterval, repeats: true) { [weak self] _ in
            self?.poll()
        }
        poll()
    }

    func stop() {
        lock.lock()
        isFollowing = false
        lock.unlock()
        timer?.invalidate()
        timer = nil
        lastSignature = ""
        DispatchQueue.main.async { [weak self] in
            self?.onTrackChanged?(nil)
        }
    }

    /// Prompts for Accessibility if needed, then returns whether we can read
    /// the player UI. Safe to call repeatedly.
    func ensureAccessibility() -> Bool {
        if AXIsProcessTrusted() { return true }
        let options = [kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String: true] as CFDictionary
        return AXIsProcessTrustedWithOptions(options)
    }

    private func poll() {
        guard let track = Self.readTrack() else {
            emitIfChanged(nil)
            return
        }
        emitIfChanged(track)
    }

    private func emitIfChanged(_ track: Track?) {
        lock.lock()
        let signature: String
        if let track {
            signature = "\(track.title)|\(track.artist)|\(track.isPlaying)"
        } else {
            signature = ""
        }
        let changed = signature != lastSignature
        lastSignature = signature
        lock.unlock()

        guard changed else { return }
        DispatchQueue.main.async { [weak self] in
            guard let self, self.isFollowing else { return }
            self.onTrackChanged?(track)
        }
    }

    /// One Accessibility snapshot of the playbar. nil when the player is not
    /// running, the window is closed, or we lack Accessibility permission.
    private static func readTrack() -> Track? {
        guard AXIsProcessTrusted() else { setStatus(.notTrusted); return nil }
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: playerBundleID).first else {
            setStatus(.noApp); return nil
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(axApp, 3.0)

        // AXWindows is often EMPTY while the player keeps running in the
        // background (window collapsed / closed). AXMainWindow still points at
        // the real window in that case — fall back to it.
        guard let window = firstWindow(of: axApp) else {
            setStatus(.noWindow); return nil
        }

        // The playbar is an AXLandmarkContentInfo group. There may be several
        // landmarks on a page, so try each candidate and take the one that
        // actually looks like a playbar (song text + at least one clock).
        let landmarks = collectLandmarks(window, maxDepth: 16)
        guard !landmarks.isEmpty else { setStatus(.noPlaybar); return nil }

        for bar in landmarks {
            if let track = parsePlaybar(bar) {
                setStatus(.ok)
                return track
            }
        }
        setStatus(.noTitle)
        return nil
    }

    /// Playbar badges ("VIP", "试听", "SQ" …) sit next to the song title and
    /// used to be mistaken for the title itself, producing unresolvable
    /// identities like "VIP · Queen".
    private static let badgeWords: Set<String> = [
        "vip", "svip", "试听", "hq", "sq", "无损", "杜比", "hi-res", "hires",
        "独家", "会员", "臻品", "母带", "全景声", "数字专辑", "mv", "原唱", "伴奏",
    ]
    private static func isBadge(_ text: String) -> Bool {
        let t = text.lowercased().trimmingCharacters(in: .whitespacesAndNewlines)
        guard t.count <= 8 else { return false }
        return badgeWords.contains(t)
    }

    /// Depth-first walk in document order — matches the visual order of the
    /// playbar: title, separator, artist link, elapsed, total.
    private static func parsePlaybar(_ bar: AXUIElement) -> Track? {
        var texts: [String] = []
        var links: [String] = []
        var pauseSeen = false
        var playSeen = false
        var visited = 0

        func visit(_ el: AXUIElement, _ depth: Int) {
            if depth > 12 || visited > 800 { return }
            visited += 1
            let role = axString(el, "AXRole") ?? ""
            switch role {
            case "AXStaticText":
                if let value = axString(el, "AXValue")?
                    .trimmingCharacters(in: .whitespacesAndNewlines),
                   (1...199).contains(value.count), value != "-", !isBadge(value) {
                    texts.append(value)
                }
            case "AXLink":
                if let title = axString(el, "AXTitle"), !title.isEmpty, !links.contains(title) {
                    links.append(title)
                }
            case "AXButton", "AXImage":
                // NetEase names the icon after the action it performs:
                // "pause" = currently playing, "play" = currently paused.
                let title = (axString(el, "AXTitle") ?? "").lowercased()
                if title == "pause" || title == "暂停" { pauseSeen = true }
                else if title == "play" || title == "播放" { playSeen = true }
            default:
                break
            }
            for child in axChildren(el) { visit(child, depth + 1) }
        }
        visit(bar, 0)

        let clock = try? NSRegularExpression(pattern: #"^\d{1,2}:\d{2}$"#)
        func isClock(_ text: String) -> Bool {
            guard let clock else { return false }
            return clock.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil
        }

        var clocks: [String] = []
        var candidates: [String] = []
        for text in texts {
            if isClock(text) { clocks.append(text) }
            else if text != "-" && text != "/" { candidates.append(text) }
        }
        // A real playbar always shows at least one clock (elapsed / total).
        guard !clocks.isEmpty, let title = candidates.first else { return nil }

        var duration: Int?
        if clocks.count > 1, let seconds = parseClock(clocks.last!) {
            duration = seconds
        } else if let seconds = parseClock(clocks[0]) {
            duration = seconds
        }

        // The artist is normally an AXLink right after the title. Fall back to
        // the next text that isn't the title itself.
        var artist = links.first ?? ""
        if artist.isEmpty, candidates.count > 1, candidates[1] != title {
            artist = candidates[1]
        }
        return Track(title: title, artist: artist, duration: duration,
                     isPlaying: pauseSeen || !playSeen)
    }

    private static func collectLandmarks(_ root: AXUIElement, maxDepth: Int) -> [AXUIElement] {
        var result: [AXUIElement] = []
        func walk(_ el: AXUIElement, _ depth: Int) {
            if depth > maxDepth || result.count > 24 { return }
            if axString(el, "AXSubrole") == "AXLandmarkContentInfo" {
                result.append(el)
                return
            }
            for child in axChildren(el) { walk(child, depth + 1) }
        }
        walk(root, 0)
        return result
    }

    // MARK: - Accessibility primitives

    private static func axString(_ element: AXUIElement, _ attribute: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success,
              let value else {
            return nil
        }
        if let string = value as? String { return string }
        if let number = value as? NSNumber { return number.stringValue }
        return nil
    }

    private static func axChildren(_ element: AXUIElement) -> [AXUIElement] {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, "AXChildren" as CFString, &value) == .success,
              let array = value as? [AnyObject] else {
            return []
        }
        return array.map { $0 as! AXUIElement }
    }

    private static func firstWindow(of app: AXUIElement) -> AXUIElement? {
        var value: CFTypeRef?
        if AXUIElementCopyAttributeValue(app, "AXWindows" as CFString, &value) == .success,
           let windows = value as? [AnyObject], let first = windows.first {
            return first as! AXUIElement
        }
        // Background playback: AXWindows can be empty while AXMainWindow is live.
        for attribute in ["AXMainWindow", "AXFocusedWindow"] {
            var window: CFTypeRef?
            if AXUIElementCopyAttributeValue(app, attribute as CFString, &window) == .success,
               let window {
                return window as! AXUIElement
            }
        }
        return nil
    }

    private static func parseClock(_ text: String) -> Int? {
        let parts = text.split(separator: ":")
        guard parts.count == 2, let minutes = Int(parts[0]), let seconds = Int(parts[1]) else {
            return nil
        }
        return minutes * 60 + seconds
    }
}
