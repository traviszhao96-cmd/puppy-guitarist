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

    private static let playerBundleID = "com.netease.163music"
    private static let pollInterval: TimeInterval = 2.0

    private var timer: Timer?
    private let lock = NSLock()
    private var lastSignature = ""
    private(set) var isFollowing = false

    /// Fires on the main thread whenever the track changes while following.
    /// nil means playback stopped or the player closed.
    var onTrackChanged: ((Track?) -> Void)?

    /// Resolves a title/artist/duration read off the player UI into a musical
    /// tonic (0-11) via the bundled track-resolver. Runs off the main thread.
    var resolveTonic: ((String, String, Int?) -> Int?)?

    private init() {}

    var isAvailable: Bool {
        guard let running = NSRunningApplication.runningApplications(withBundleIdentifier: Self.playerBundleID).first else {
            return false
        }
        _ = running
        return true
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
        guard let app = NSRunningApplication.runningApplications(withBundleIdentifier: playerBundleID).first else {
            return nil
        }
        let axApp = AXUIElementCreateApplication(app.processIdentifier)
        AXUIElementSetMessagingTimeout(axApp, 3.0)

        guard let window = firstWindow(of: axApp),
              let bar = findElement(window, subrole: "AXLandmarkContentInfo", maxDepth: 12) else {
            return nil
        }

        var texts: [String] = []
        var links: [String] = []
        var seen = Set<String>()
        var queue: [AXUIElement] = [bar]
        var guard_ = 0
        while !queue.isEmpty, guard_ < 400 {
            guard_ += 1
            let el = queue.removeFirst()
            if let role = axString(el, "AXRole") {
                if role == "AXStaticText" {
                    if let value = axString(el, "AXValue")?
                        .trimmingCharacters(in: .whitespacesAndNewlines),
                       (1...199).contains(value.count),
                       value != "-", !seen.contains(value) {
                        texts.append(value)
                        seen.insert(value)
                    }
                } else if role == "AXLink" {
                    if let title = axString(el, "AXTitle"), !seen.contains(title) {
                        links.append(title)
                        seen.insert(title)
                    }
                }
            }
            queue.append(contentsOf: axChildren(el))
        }

        let clock = try? NSRegularExpression(pattern: #"^\d{1,2}:\d{2}$"#)
        var times: [String] = []
        var title: String?
        for text in texts {
            if let clock, clock.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)) != nil {
                times.append(text)
            } else if title == nil || text.count > title!.count {
                title = text
            }
        }
        guard let title else { return nil }

        var duration: Int?
        if times.count > 1, let seconds = parseClock(times[1]) {
            duration = seconds
        }

        let playing = findElement(bar, title: "pause", maxDepth: 10) != nil
        return Track(title: title, artist: links.first ?? "", duration: duration, isPlaying: playing)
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
        guard AXUIElementCopyAttributeValue(app, "AXWindows" as CFString, &value) == .success,
              let windows = value as? [AnyObject] else {
            return nil
        }
        return windows.first.map { $0 as! AXUIElement }
    }

    /// Depth-first search for the first element whose `subrole` or `title`
    /// attribute equals the needle.
    private static func findElement(_ root: AXUIElement,
                                    subrole: String? = nil,
                                    title: String? = nil,
                                    maxDepth: Int) -> AXUIElement? {
        if maxDepth < 0 { return nil }
        if let subrole, axString(root, "AXSubrole") == subrole { return root }
        if let title, axString(root, "AXTitle") == title { return root }
        for child in axChildren(root) {
            if let hit = findElement(child, subrole: subrole, title: title, maxDepth: maxDepth - 1) {
                return hit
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
