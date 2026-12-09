import AppKit
import QuartzCore
import ApplicationServices

final class GuitarSolo: NSObject {
    static let shared = GuitarSolo()
    private static let enabledKey = "PuppyGuitarist.Solo.Enabled"
    private static let tonicKey = "PuppyGuitarist.Solo.Tonic"
    private static let styleKey = "PuppyGuitarist.Solo.Style"
    private static let volumeKey = "PuppyGuitarist.Solo.Volume"
    private static let followKey = "PuppyGuitarist.Solo.FollowNetease"
    private static let chordKey = "PuppyGuitarist.Solo.Chords"
    private static let modeKey = "PuppyGuitarist.Solo.Mode"
    /// Key resolved from the currently playing song. Kept separate from the
    /// user's manual tonic so turning follow off restores their own choice.
    private static let followTonicKey = "PuppyGuitarist.Follow.Tonic"
    private static let followModeKey = "PuppyGuitarist.Follow.Mode"
    private static let notes = ["C", "C♯", "D", "E♭", "E", "F", "F♯", "G", "A♭", "A", "B♭", "B"]

    private enum Style: String, CaseIterable {
        case blues, rock, major

        var title: String {
            switch self {
            case .blues: return L("布鲁斯", "Blues", "Блюз")
            case .rock: return L("摇滚", "Rock", "Рок")
            case .major: return L("大调五声音阶", "Major Pentatonic", "Мажорная пентатоника")
            }
        }
    }

    private let defaults = UserDefaults.standard
    private let resources = Bundle.main.resourceURL?.appendingPathComponent("GuitarSolo", isDirectory: true)
    private var melody: GuitarSoloMelody?
    private var sound: GuitarSoloSound?
    private var idle: Timer?
    /// Retained for the lifetime of the app: a local resolver used to be freed
    /// before its async search finished, so the key never reached the solo.
    private let resolver = TrackResolver()
    private var enabled: Bool { defaults.bool(forKey: Self.enabledKey) }
    var isActive: Bool { enabled && BeagleGuitar.enabled }

    /// The user's own choice (what the Tonic menu sets).
    private var manualTonic: Int {
        let value = defaults.object(forKey: Self.tonicKey) as? Int ?? 9
        return Self.notes.indices.contains(value) ? value : 9
    }

    /// The tonic actually used for playing: the detected song key while
    /// following, otherwise the manual choice.
    private var effectiveTonic: Int {
        guard followEnabled,
              let value = defaults.object(forKey: Self.followTonicKey) as? Int,
              Self.notes.indices.contains(value) else { return manualTonic }
        return value
    }

    private var effectiveMode: String {
        guard followEnabled, let mode = defaults.string(forKey: Self.followModeKey) else {
            return defaults.string(forKey: Self.modeKey) ?? "major"
        }
        return mode
    }

    private var tonic: Int { manualTonic }

    var followEnabled: Bool { defaults.bool(forKey: Self.followKey) }

    /// On by default: pressing several keys together strums a chord.
    private var chordEnabled: Bool {
        guard let value = defaults.object(forKey: Self.chordKey) as? Bool else { return true }
        return value
    }

    /// Keys currently held down, used to detect a simultaneous press.
    private var pressedKeys: Set<PhysicalKey> = []
    private var lastKeyDownAt: TimeInterval = 0

    private(set) var currentTrack: NeteaseFollow.Track?

    private static let followOn = L("跟随网易云曲调", "Follow NetEase Key", "Следить за NetEase")
    private static let following = L("正在跟随 · ", "Following · ", "Слежу · ")
    private static let followHint = L("读取网易云播放条需要「辅助功能」权限", "Reading the NetEase playbar needs Accessibility permission", "Для чтения панели NetEase нужен доступ к «Особым возможностям»")
    private static let toastFollowOn = L("🎵 已开启跟随 · 正在识别", "🎵 Following on · detecting", "🎵 Слежу · определяю")
    private static let toastFollowOff = L("🎵 已关闭跟随", "🎵 Following off", "🎵 Слежение выкл.")
    private static let followOffHint = L("未开启 · 点击上方开关启用", "Off · flip the switch above", "Выкл. · включите переключатель выше")
    private static let grantLapsed = L("授权已失效 · 系统设置里把 GuitarPuppy 关→开一次", "Grant lapsed · toggle GuitarPuppy off→on in Accessibility", "Разрешение слетело · выключите и включите GuitarPuppy в настройках")
    private static let toastGrantLapsed = L("⚠️ 辅助功能授权失效，请重新打开一次开关", "⚠️ Accessibility grant lapsed, please re-toggle it", "⚠️ Разрешение слетело, включите заново")
    private static let chordOn = L("多键和弦", "Multi-key Chords", "Аккорды по нескольким клавишам")
    private static let chordHint = L("同时按 2–4 个键 → 三和弦 / 七和弦", "Hold 2–4 keys → triad / seventh chord", "2–4 клавиши → трезвучие / септаккорд")
    private static let toastChordOn = L("🎸 多键和弦已开启", "🎸 Multi-key chords on", "🎸 Аккорды включены")
    private static let toastChordOff = L("🎸 多键和弦已关闭", "🎸 Multi-key chords off", "🎸 Аккорды выключены")

    /// Injected by AppDelegate: shows a floating pill above the pet's head.
    var showToast: ((String) -> Void)?

    private static let toastTrack = L("🎵 正在播放", "🎵 Now playing", "🎵 Играет")
    private static let toastResolved = L("🎸 调式已锁定", "🎸 Key locked", "🎸 Лад определён")
    private static let toastResolving = L("🔍 识别中", "🔍 Detecting", "🔍 Определение")
    private static let toastKeySwitched = L("· 主音已切换", "· tonic switched", "· тоника сменена")
    private static let toastKeyFailed = L("⚠️ 未能识别调式 · 沿用主音", "⚠️ Key unknown · keeping tonic", "⚠️ Лад не найден · оставляю тонику")

    /// Last track identity we announced, so a re-resolve of the same song
    /// doesn't re-announce.
    private var lastAnnouncedSignature = ""
    /// Whether we already showed the "resolving" pill for the current track.
    private var resolvingShown = false
    /// Whether the "key unknown" warning was already shown for this song.
    private var resolveFailedShown = false
    private let resolveModes = [L("大调", "Major", "Мажор"), L("小调", "Minor", "Минор")]

    private var style: Style { Style(rawValue: defaults.string(forKey: Self.styleKey) ?? "") ?? .blues }
    private var volume: Int { max(0, min(100, defaults.object(forKey: Self.volumeKey) as? Int ?? 50)) }

    private var pickup: GuitarSoloSound.Pickup {
        switch BeagleGuitar.selectedGuitar.family {
        case .strat: return .stratNeck
        case .silverSky: return .stratBridge
        case .tele: return .tele
        }
    }

    private var amp: GuitarSoloSound.Amp {
        switch BeagleGuitar.selectedAmplifier {
        case .marshall: return .marshall
        case .orange: return .orange
        case .mesa: return .mesa
        case .hiwatt: return .hiwatt
        case .vox: return .vox
        case .fender: return .fender
        }
    }

    private func prepare() -> Bool {
        guard let resources else { return false }
        if melody == nil { melody = GuitarSoloMelody(resources: resources) }
        if sound == nil { sound = GuitarSoloSound(resources: resources) }
        if followEnabled { startFollowing() }
        return melody != nil && sound?.prepare(pickup: pickup, amp: amp) == true
    }

    // MARK: - NetEase follow

    private func startFollowing() {
        NeteaseFollow.shared.onTrackChanged = handleTrack
        guard !NeteaseFollow.shared.isFollowing else { return }
        NeteaseFollow.shared.start()
    }

    /// Called at launch: if the user left "follow NetEase" on, resume the poll
    /// without waiting for a keystroke or a menu click. Silent when the
    /// Accessibility grant is missing (the menu switch will prompt instead).
    func restoreFollowing() {
        let trusted = AXIsProcessTrusted()
        NSLog("[GuitarPuppy][Follow] restore: enabled=\(followEnabled) trusted=\(trusted)")
        UserDefaults.standard.set("enabled=\(followEnabled) trusted=\(trusted)", forKey: "PuppyGuitarist.Follow.Launch")
        guard followEnabled else { return }
        // Start the poll unconditionally. readTrack() re-checks trust on every
        // tick; querying TCC in the first milliseconds after launch can
        // transiently report false even when the grant is present, and bailing
        // out here used to leave following dead for the whole session.
        startFollowing()
    }

    private func stopFollowing() {
        NeteaseFollow.shared.stop()
        currentTrack = nil
    }

    private func handleTrack(_ track: NeteaseFollow.Track?) {
        let label = track.map { "\($0.title) · \($0.artist)" } ?? ""
        NSLog("[GuitarPuppy][Follow] track: \(label.isEmpty ? "nil" : label)")
        UserDefaults.standard.set(label, forKey: "PuppyGuitarist.Follow.LastTrack")
        currentTrack = track
        guard let track, !track.title.isEmpty else {
            lastAnnouncedSignature = ""
            resolvingShown = false
            resolveFailedShown = false
            return
        }
        let signature = "\(track.title)|\(track.artist)"
        // A brand-new song: announce what we heard, then work out the key.
        if signature != lastAnnouncedSignature {
            lastAnnouncedSignature = signature
            resolvingShown = false
            resolveFailedShown = false
        }
        if !resolvingShown {
            resolvingShown = true
            announce("\(Self.toastTrack) \(track.artist.isEmpty ? track.title : "\(track.title) · \(track.artist)")")
        }
        // The resolver is a retained property: its async catalogue search must
        // outlive this method call. Write to the FOLLOW keys, not the manual
        // tonic, so switching follow off restores the user's own choice.
        resolver.resolveTonic(title: track.title, artist: track.artist, duration: track.duration) { [weak self, track] result in
            guard let self else { return }
            guard self.lastAnnouncedSignature == "\(track.title)|\(track.artist)" else { return }
            if let resolved = result {
                self.defaults.set(resolved.tonic, forKey: Self.followTonicKey)
                self.defaults.set(resolved.mode, forKey: Self.followModeKey)
                self.defaults.set(resolved.mode, forKey: Self.modeKey)
                self.defaults.set("\(Self.notes[resolved.tonic]) \(resolved.mode)", forKey: "PuppyGuitarist.Follow.LastKey")
                let modeTitle = resolved.mode == "minor" ? self.resolveModes[1] : self.resolveModes[0]
                self.announce("\(Self.toastResolved) \(Self.notes[resolved.tonic]) \(modeTitle) \(Self.toastKeySwitched)")
            } else {
                self.defaults.set("failed: \(track.title) · \(track.artist)", forKey: "PuppyGuitarist.Follow.LastKey")
                guard !self.resolveFailedShown else { return }
                self.resolveFailedShown = true
                self.announce("\(Self.toastKeyFailed) \(Self.notes[self.effectiveTonic])")
            }
        }
    }

    private func announce(_ text: String) {
        showToast?(text)
    }

    @objc private func openAccessibilitySettings() {
        guard let url = URL(string: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility") else {
            return
        }
        NSWorkspace.shared.open(url)
    }

    @objc private func toggleChords() {
        let next = !chordEnabled
        defaults.set(next, forKey: Self.chordKey)
        pressedKeys.removeAll()
        announce(next ? Self.toastChordOn : Self.toastChordOff)
    }

    @objc private func toggleFollow() {
        if followEnabled {
            // After a rebuild the ad-hoc signature changes and macOS drops the
            // Accessibility grant. Don't silently switch the feature off —
            // point the user at the setting they need to refresh.
            guard AXIsProcessTrusted() else {
                announce(Self.toastGrantLapsed)
                openAccessibilitySettings()
                return
            }
            defaults.set(false, forKey: Self.followKey)
            stopFollowing()
            announce(Self.toastFollowOff)
            return
        }
        guard NeteaseFollow.shared.ensureAccessibility() else {
            let alert = NSAlert()
            alert.messageText = L("需要「辅助功能」权限", "Accessibility Permission Needed", "Нужен доступ к «Особым возможностям»")
            alert.informativeText = L("请在系统设置 > 隐私与安全性 > 辅助功能中允许 GuitarPuppy，然后重新打开此开关。",
                                     "Allow GuitarPuppy in System Settings > Privacy & Security > Accessibility, then flip this switch again.",
                                     "Разрешите GuitarPuppy в Системных настройках > Конфиденциальность и безопасность > Особые возможности, затем повторите.")
            alert.runModal()
            return
        }
        defaults.set(true, forKey: Self.followKey)
        startFollowing()
        announce(Self.toastFollowOn)
        // If nothing was detected after a few polls, tell the user exactly
        // where the chain stopped instead of leaving them guessing.
        DispatchQueue.main.asyncAfter(deadline: .now() + 4) { [weak self] in
            guard let self, self.followEnabled, self.currentTrack == nil else { return }
            self.announce(self.statusText())
        }
    }

    /// Human-readable follow state shown as a separate (non-clickable) menu
    /// row, plus used as the diagnostic toast.
    private func statusText() -> String {
        if !followEnabled { return Self.followOffHint }
        guard AXIsProcessTrusted() else { return Self.grantLapsed }
        if let track = currentTrack {
            let modeTitle = effectiveMode == "minor" ? resolveModes[1] : resolveModes[0]
            let identity = track.artist.isEmpty ? track.title : "\(track.title) · \(track.artist)"
            return Self.following + identity + " · \(Self.notes[effectiveTonic]) \(modeTitle)"
        }
        switch NeteaseFollow.lastStatus {
        case .ok:
            return L("正在识别…", "Detecting…", "Определение…")
        case .noApp:
            return L("未检测到网易云音乐在运行", "NetEase Cloud Music isn't running", "NetEase Music не запущен")
        case .noWindow:
            return L("读不到网易云窗口（窗口已收起？）", "Can't read the NetEase window (collapsed?)", "Окно NetEase недоступно")
        case .noPlaybar:
            return L("没找到播放条 · 请打开网易云主窗口", "Playbar not found · open the NetEase window", "Панель воспроизведения не найдена")
        case .noTitle:
            return L("播放条里没读到歌名", "No song title in the playbar", "Название трека не найдено")
        case .notTrusted:
            return Self.followHint
        }
    }

    func play(key: PhysicalKey) -> Bool {
        guard isActive else { return false }
        let flags = NSEvent.modifierFlags.intersection([.command, .control, .option])
        guard flags.isEmpty else { return true }
        switch key {
        case .k0, .k1, .k2, .k3, .k4, .k5, .k6, .k7, .k8, .k9,
             .grave, .minus, .equal, .backspace, .leftBracket, .rightBracket,
             .backslash, .semicolon, .quote, .enter, .comma, .period, .slash, .space:
            break
        default:
            guard key.rawValue.utf8.count == 1 else { return true }
        }

        let now = CACurrentMediaTime()
        // Guard against a missed keyUp (InputEngine's stuck-key cleanup is
        // silent): anything older than 300 ms is no longer "held together".
        if now - lastKeyDownAt > 0.3 { pressedKeys.removeAll() }
        // A simultaneous press = a key is still physically held and this one
        // lands within 110 ms. Ordinary typing releases each key first, so it
        // keeps playing single notes with zero added latency.
        let simultaneous = chordEnabled && !pressedKeys.isEmpty
            && (now - lastKeyDownAt) < 0.11
        lastKeyDownAt = now
        pressedKeys.insert(key)

        guard prepare() else { return false }
        let played: Bool
        if simultaneous {
            played = playChord(count: min(pressedKeys.count, 4))
        } else {
            guard let note = melody?.next(at: now, tonic: effectiveTonic,
                                          style: style.rawValue,
                                          accent: key == .enter),
                  sound?.play(note, pickup: pickup, amp: amp,
                              volume: Float(volume) / 100) == true else { return false }
            played = true
        }
        guard played else { return false }
        if let idle { idle.fireDate = Date(timeIntervalSinceNow: 2) }
        else {
            idle = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in
                self?.stop()
            }
        }
        return true
    }

    /// Called on keyUp so we know which keys are genuinely still held.
    func release(key: PhysicalKey) {
        pressedKeys.remove(key)
    }

    private func playChord(count: Int) -> Bool {
        sound?.playChord(chordNotes(count: count), pickup: pickup, amp: amp,
                         volume: Float(volume) / 100) == true
    }

    /// Builds a chord in the current key. Blues/rock gets a dominant 7th,
    /// major pentatonic follows the detected major/minor mode. 2 keys give a
    /// triad, 3+ keys add the 7th. Root sits at C3+B (MIDI 48 + tonic).
    private func chordNotes(count: Int) -> [GuitarSoloNote] {
        let minor = effectiveMode == "minor"
        let intervals: [Int]
        switch style {
        case .major: intervals = minor ? [0, 3, 7, 10] : [0, 4, 7, 11]
        case .blues, .rock: intervals = [0, 4, 7, 10]
        }
        let voiceCount = min(max(count + 1, 3), 4)
        let root = 48 + effectiveTonic
        return (0..<voiceCount).map { index in
            GuitarSoloNote(pitch: root + intervals[index],
                           fromPitch: nil,
                           velocity: index == 0 ? 0.9 : 0.78 - Float(index) * 0.05,
                           articulation: .pick,
                           rate: 6)
        }
    }

    func stop() {
        idle?.invalidate()
        idle = nil
        pressedKeys.removeAll()
        sound?.stop()
    }

    func menuItem() -> NSMenuItem {
        let root = NSMenuItem(title: L("打字独奏", "Typing Solo", "Соло при наборе"), action: nil, keyEquivalent: "")
        let menu = NSMenu()
        menu.addItem(option(L("启用旋律", "Enable Melody", "Включить мелодию"), #selector(toggle), selected: enabled))
        menu.addItem(.separator())

        let liveTonic = effectiveTonic
        let keyMenu = NSMenu()
        for (index, name) in Self.notes.enumerated() {
            keyMenu.addItem(option(name, #selector(changeTonic(_:)), index, selected: liveTonic == index))
        }
        menu.addItem(submenu(followEnabled
            ? L("主音（跟随中）", "Tonic (following)", "Тоника (слежение)")
            : L("主音", "Tonic", "Тоника"), keyMenu))
        // Make the tonic that is actually driving the solo visible — otherwise
        // a stuck "A" looks like the feature never worked.
        let modeTitle = effectiveMode == "minor" ? resolveModes[1] : resolveModes[0]
        let keyRow = NSMenuItem(title: (followEnabled
            ? L("🎵 当前生效：", "🎵 In use: ", "🎵 Активно: ")
            : L("🎵 手动主音：", "🎵 Manual tonic: ", "🎵 Вручную: "))
            + "\(Self.notes[liveTonic]) \(modeTitle)", action: nil, keyEquivalent: "")
        keyRow.isEnabled = false
        menu.addItem(keyRow)

        let styles = NSMenu()
        for item in Style.allCases {
            styles.addItem(option(item.title, #selector(changeStyle(_:)), item.rawValue, selected: style == item))
        }
        menu.addItem(submenu(L("乐句风格", "Phrase Style", "Стиль фраз"), styles))

        // Keep the switch's title stable — a checkmark shows on/off. Overwriting
        // it with a status string made it look like a label nobody could click.
        menu.addItem(option(Self.followOn, #selector(toggleFollow), nil, selected: followEnabled))
        let status = NSMenuItem(title: statusText(), action: nil, keyEquivalent: "")
        status.isEnabled = false
        menu.addItem(status)
        if followEnabled && !AXIsProcessTrusted() {
            let fix = NSMenuItem(
                title: L("前往辅助功能设置…", "Open Accessibility Settings…", "Открыть настройки доступа…"),
                action: #selector(openAccessibilitySettings), keyEquivalent: "")
            fix.target = self
            menu.addItem(fix)
        }

        menu.addItem(.separator())
        menu.addItem(option(Self.chordOn, #selector(toggleChords), nil, selected: chordEnabled))
        let chordStatus = NSMenuItem(title: Self.chordHint, action: nil, keyEquivalent: "")
        chordStatus.isEnabled = false
        menu.addItem(chordStatus)

        let volumes = NSMenu()
        for level in [25, 50, 75, 100] {
            volumes.addItem(option("\(level)%", #selector(changeVolume(_:)), level, selected: volume == level))
        }
        menu.addItem(submenu(L("独奏音量", "Solo Volume", "Громкость соло"), volumes))
        root.submenu = menu
        return root
    }

    private func submenu(_ title: String, _ menu: NSMenu) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: nil, keyEquivalent: "")
        item.submenu = menu
        return item
    }

    private func option(_ title: String, _ action: Selector, _ value: Any? = nil, selected: Bool) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        item.representedObject = value
        item.state = selected ? .on : .off
        return item
    }

    @objc private func toggle() {
        if enabled {
            defaults.set(false, forKey: Self.enabledKey)
            stop()
        } else {
            guard prepare() else {
                let alert = NSAlert()
                alert.messageText = L("无法启用打字独奏", "Typing Solo Unavailable", "Соло недоступно")
                alert.informativeText = L("应用内的吉他采样或乐句未能载入。", "The bundled guitar samples or phrases could not be loaded.", "Не удалось загрузить гитарные сэмплы или фразы.")
                alert.runModal()
                return
            }
            BeagleGuitar.enabled = true
            defaults.set(true, forKey: Self.enabledKey)
        }
        melody?.reset()
    }

    @objc private func changeTonic(_ item: NSMenuItem) {
        guard let value = item.representedObject as? Int else { return }
        defaults.set(value, forKey: Self.tonicKey)
        // While following, a manual pick overrides the detected key until the
        // next song resolves (and stays as the fallback when follow is off).
        if followEnabled { defaults.set(value, forKey: Self.followTonicKey) }
    }

    @objc private func changeStyle(_ item: NSMenuItem) {
        if let value = item.representedObject as? String { defaults.set(value, forKey: Self.styleKey) }
    }

    @objc private func changeVolume(_ item: NSMenuItem) {
        guard let value = item.representedObject as? Int else { return }
        defaults.set(value, forKey: Self.volumeKey)
        sound?.engine.mainMixerNode.outputVolume = Float(value) / 100
    }
}
