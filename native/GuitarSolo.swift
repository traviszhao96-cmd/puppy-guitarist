import AppKit
import QuartzCore

final class GuitarSolo: NSObject {
    static let shared = GuitarSolo()
    private static let enabledKey = "PuppyGuitarist.Solo.Enabled"
    private static let tonicKey = "PuppyGuitarist.Solo.Tonic"
    private static let styleKey = "PuppyGuitarist.Solo.Style"
    private static let volumeKey = "PuppyGuitarist.Solo.Volume"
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
    private var enabled: Bool { defaults.bool(forKey: Self.enabledKey) }
    var isActive: Bool { enabled && BeagleGuitar.enabled }

    private var tonic: Int {
        let value = defaults.object(forKey: Self.tonicKey) as? Int ?? 9
        return Self.notes.indices.contains(value) ? value : 9
    }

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
        return melody != nil && sound?.prepare(pickup: pickup, amp: amp) == true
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
        guard prepare(),
              let note = melody?.next(at: CACurrentMediaTime(), tonic: tonic, style: style.rawValue, accent: key == .enter),
              sound?.play(note, pickup: pickup, amp: amp, volume: Float(volume) / 100) == true else { return false }
        if let idle { idle.fireDate = Date(timeIntervalSinceNow: 2) }
        else {
            idle = Timer.scheduledTimer(withTimeInterval: 2, repeats: false) { [weak self] _ in
                self?.stop()
            }
        }
        return true
    }

    func stop() {
        idle?.invalidate()
        idle = nil
        sound?.stop()
    }

    func menuItem() -> NSMenuItem {
        let root = NSMenuItem(title: L("打字独奏", "Typing Solo", "Соло при наборе"), action: nil, keyEquivalent: "")
        let menu = NSMenu()
        menu.addItem(option(L("启用旋律", "Enable Melody", "Включить мелодию"), #selector(toggle), selected: enabled))
        menu.addItem(.separator())

        let keyMenu = NSMenu()
        for (index, name) in Self.notes.enumerated() {
            keyMenu.addItem(option(name, #selector(changeTonic(_:)), index, selected: tonic == index))
        }
        menu.addItem(submenu(L("主音", "Tonic", "Тоника"), keyMenu))

        let styles = NSMenu()
        for item in Style.allCases {
            styles.addItem(option(item.title, #selector(changeStyle(_:)), item.rawValue, selected: style == item))
        }
        menu.addItem(submenu(L("乐句风格", "Phrase Style", "Стиль фраз"), styles))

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
        if let value = item.representedObject as? Int { defaults.set(value, forKey: Self.tonicKey) }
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
