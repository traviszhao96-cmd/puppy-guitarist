import AppKit
import ImageIO
import QuartzCore

enum BeagleGuitar {
    private static let setting = "KuroCat.BeagleGuitar"
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: setting) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: setting) }
    }

    enum GuitarFamily: String, CaseIterable {
        case strat = "Fender ST"
        case silverSky = "PRS Silver Sky"
        case tele = "Fender Telecaster"

        var colors: [Guitar] { Guitar.allCases.filter { $0.family == self } }
    }

    enum Guitar: String, CaseIterable {
        case sunburst = "stratocaster-sunburst"
        case black = "stratocaster-black"
        case srv = "stratocaster-srv-relic"
        case skyBlue = "silver-sky-blue"
        case skyGreen = "silver-sky-green"
        case skyPink = "silver-sky-pink"
        case skyWhite = "silver-sky-white"
        case telecaster = "telecaster-1951"
        case teleButterscotchRelic = "telecaster-butterscotch-relic"
        case teleSunburst = "telecaster-sunburst"
        case teleSunburstRelic = "telecaster-sunburst-relic"
        case teleAppleRed = "telecaster-candy-apple-red"

        var family: GuitarFamily {
            switch self {
            case .sunburst, .black, .srv: return .strat
            case .skyBlue, .skyGreen, .skyPink, .skyWhite: return .silverSky
            case .telecaster, .teleButterscotchRelic, .teleSunburst, .teleSunburstRelic, .teleAppleRed: return .tele
            }
        }

        var title: String {
            switch self {
            case .sunburst: return L("三色日落", "Three-tone sunburst", "Трёхцветный санбёрст")
            case .black: return L("经典黑", "Classic Black", "Классический чёрный")
            case .srv: return "SRV Custom Shop Relic"
            case .skyBlue: return L("天空蓝", "Sky Blue", "Голубой")
            case .skyGreen: return L("薄荷绿", "Mint Green", "Мятный")
            case .skyPink: return L("珊瑚粉", "Coral Pink", "Коралловый")
            case .skyWhite: return L("奶油白", "Cream White", "Кремовый")
            case .telecaster: return L("1951 奶油黄", "1951 Butterscotch", "1951 Баттерскотч")
            case .teleButterscotchRelic: return L("做旧奶油黄", "Butterscotch Relic", "Баттерскотч Relic")
            case .teleSunburst: return L("三色日落", "Three-tone sunburst", "Трёхцветный санбёрст")
            case .teleSunburstRelic: return L("做旧日落", "Sunburst Relic", "Санбёрст Relic")
            case .teleAppleRed: return L("苹果红", "Candy Apple Red", "Карамельный красный")
            }
        }
    }

    enum Amplifier: String, CaseIterable {
        case marshall = "marshall-stack"
        case orange = "orange-or120-stack"
        case mesa = "mesa-dual-rectifier-stack"
        case hiwatt = "hiwatt-dr103-stack"
        case vox = "vox-ac30"
        case fender = "fender-twin-reverb"

        var isStack: Bool { self != .vox && self != .fender }

        var title: String {
            switch self {
            case .marshall: return "Marshall Stack"
            case .orange: return "Orange OR120 + 4×12"
            case .mesa: return "Mesa/Boogie Dual Rectifier + 4×12"
            case .hiwatt: return "Hiwatt DR103 + 4×12"
            case .vox: return "Vox AC30"
            case .fender: return "Fender Twin Reverb"
            }
        }
    }

    static var selectedGuitar: Guitar {
        get { Guitar(rawValue: UserDefaults.standard.string(forKey: "KuroCat.GuitarModel") ?? "") ?? .sunburst }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "KuroCat.GuitarModel") }
    }

    static var selectedAmplifier: Amplifier {
        get { Amplifier(rawValue: UserDefaults.standard.string(forKey: "KuroCat.GuitarAmplifier") ?? "") ?? .marshall }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "KuroCat.GuitarAmplifier") }
    }

    static var comboEffects: Bool {
        get { UserDefaults.standard.object(forKey: "KuroCat.GuitarComboEffects") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "KuroCat.GuitarComboEffects") }
    }

    static var singingNotes: Bool {
        get { UserDefaults.standard.object(forKey: "KuroCat.GuitarSingingNotes") as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: "KuroCat.GuitarSingingNotes") }
    }

    enum Character: String, CaseIterable {
        case cavalier = "Cavalier"
        case beagle = "Beagle"

        var title: String {
            switch self {
            case .cavalier: return L("查理王吉他手", "Cavalier Guitarist", "Кавалер-гитарист")
            case .beagle: return L("比格吉他手", "Beagle Guitarist", "Бигль-гитарист")
            }
        }
    }

    static var selectedCharacter: Character {
        get { Character(rawValue: UserDefaults.standard.string(forKey: "KuroCat.GuitarCharacter") ?? "") ?? .cavalier }
        set { UserDefaults.standard.set(newValue.rawValue, forKey: "KuroCat.GuitarCharacter") }
    }

    private static let skins = Dictionary(uniqueKeysWithValues: Character.allCases.map { character in
        var skin = SkinSpec.builtIn(.classicBlack)
        skin.id = "local:beagle-guitar"
        skin.name = character.title
        skin.renderStyle = .beagle
        return (character, skin)
    })
    static var skin: SkinSpec { skins[selectedCharacter]! }

    static func badgeAnchor(for key: PhysicalKey) -> CGPoint {
        let position = KeyboardLayout.lookup[key.visualKey]?.normalizedCenter ?? CGPoint(x: 0.5, y: 0.5)
        if selectedAmplifier == .marshall {
            return CGPoint(x: 58 + position.x * 58, y: 186 + position.y * 47)
        }
        let rect = amplifierFrame
        let grilleTop: CGFloat = selectedAmplifier.isStack ? 0.47 : 0.36
        return CGPoint(x: rect.minX + 9 + position.x * (rect.width - 24),
                       y: rect.minY + rect.height * (grilleTop + position.y * (0.81 - grilleTop)))
    }
    private static let angle: CGFloat = -0.32
    private static let origin = CGPoint(x: 197, y: 224)
    private static let width: CGFloat = 188
    private static let left: CGFloat = -49
    private static let strumX = left + width * 0.223

    enum Reaction {
        case idle, angry, singing
    }

    struct Motion {
        static let sparkLifetime: CFTimeInterval = 0.52
        var fret: CGFloat = 0.5
        private var presses: [CFTimeInterval] = []
        private var last = -CFTimeInterval.infinity
        private var rapid = -CFTimeInterval.infinity
        private var rapidStart = -CFTimeInterval.infinity
        private(set) var comboHits = 0
        private(set) var impacts: [Impact] = []

        struct Impact {
            let time: CFTimeInterval
            let hits: Int
            let direction: CGFloat
        }

        func comboAge(_ now: CFTimeInterval) -> CFTimeInterval {
            now - rapid
        }
        private(set) var direction: CGFloat = 1

        mutating func tap(_ time: CFTimeInterval) {
            last = time
            direction *= -1
            presses.removeAll { time - $0 > 0.55 }
            presses.append(time)
            impacts.removeAll { time - $0.time >= Self.sparkLifetime }
            guard presses.count >= 4 else { return }
            if time - rapid > 0.45 {
                rapidStart = time
                comboHits = 3
            }
            comboHits += 1
            impacts.append(Impact(time: time, hits: comboHits, direction: direction))
            rapid = time
        }

        func reaction(_ now: CFTimeInterval) -> Reaction {
            if rapid - rapidStart >= 2.55, now - rapid < 0.95 { return .singing }
            if now - rapid < 0.60, rapid - rapidStart >= 0.65 { return .angry }
            return .idle
        }

        func singingNoteOpacity(_ now: CFTimeInterval) -> CGFloat {
            max(0, min(1, (rapid - rapidStart - 2.55) / 0.22, (0.95 - (now - rapid)) / 0.26))
        }

        func flash(_ now: CFTimeInterval) -> CGFloat {
            let progress = min(1, max(0, (now - rapid) / 0.44))
            return CGFloat(pow(1 - progress, 1.5))
        }

        func strum(_ now: CFTimeInterval) -> CGFloat {
            let pace = CGFloat(0.22) - flash(now) * 0.10
            let age = CGFloat(now - last)
            guard age >= 0, age < pace else { return 0 }
            return direction * sin(.pi * age / pace) * (1 + flash(now) * 0.22)
        }
    }

    private static func load(_ name: String, subdirectory: String = "BeagleGuitar") -> CGImage? {
        guard let url = Bundle.main.url(forResource: name, withExtension: "png", subdirectory: subdirectory),
              let source = CGImageSourceCreateWithURL(url as CFURL, nil) else { return nil }
        return CGImageSourceCreateImageAtIndex(source, 0, nil)
    }

    private static func outlined(_ image: CGImage, radius: CGFloat) -> CGImage {
        guard let ctx = CGContext(data: nil, width: image.width, height: image.height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(),
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return image }
        let rect = CGRect(x: 0, y: 0, width: image.width, height: image.height)
        for step in 0..<8 {
            let theta = CGFloat(step) * .pi / 4
            ctx.draw(image, in: rect.offsetBy(dx: radius * cos(theta), dy: radius * sin(theta)))
        }
        ctx.setBlendMode(.sourceIn)
        ctx.setFillColor(CGColor(red: 0.204, green: 0.157, blue: 0.129, alpha: 1))
        ctx.fill(rect)
        ctx.setBlendMode(.normal)
        ctx.draw(image, in: rect)
        return ctx.makeImage() ?? image
    }

    private static let characterParts = Dictionary(uniqueKeysWithValues: Character.allCases.map { character in
        let files: [(String, String, CGFloat)] = [
            ("head", "head", 3.6), ("earR", "ear-left", 3.35), ("earL", "ear-right", 3.33), ("body", "body", 0)
        ]
        var images: [String: CGImage] = [:]
        for (key, file, stroke) in files {
            if let image = load(file, subdirectory: "BeagleGuitar/\(character.rawValue)") {
                images[key] = stroke > 0 ? outlined(image, radius: stroke) : image
            }
        }
        return (character, images)
    })
    static var parts: [String: CGImage] { characterParts[selectedCharacter] ?? [:] }

    private static let guitars: [Guitar: CGImage] = {
        var images: [Guitar: CGImage] = [:]
        for model in Guitar.allCases {
            images[model] = load(model.rawValue)
        }
        if let blue = images[.skyBlue] {
            images[.skyGreen] = recoloredBody(blue, target: (99, 188, 158))
            images[.skyPink] = recoloredBody(blue, target: (221, 125, 141))
            images[.skyWhite] = recoloredBody(blue, target: (239, 224, 195))
        }
        return images
    }()
    private static var guitar: CGImage? { guitars[selectedGuitar] ?? guitars[.sunburst] }

    /// Change only the keyed blue body paint. Keep the original alpha and signed shading.
    private static func recoloredBody(_ source: CGImage, target: (Double, Double, Double)) -> CGImage {
        let width = source.width, height = source.height
        guard let space = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: width, height: height, bitsPerComponent: 8,
                                  bytesPerRow: width * 4, space: space,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue),
              let pixels = ctx.data?.assumingMemoryBound(to: UInt8.self) else { return source }
        ctx.draw(source, in: CGRect(x: 0, y: 0, width: width, height: height))
        for y in 0..<height {
            for x in 0..<(width * 48 / 100) {
                let i = (y * width + x) * 4
                let a = Double(pixels[i + 3]) / 255
                guard a > 0 else { continue }
                let r = Double(pixels[i]) / a
                let g = Double(pixels[i + 1]) / a
                let b = Double(pixels[i + 2]) / a
                let mask = min(1, max(0, (b - r - 18) / 42), max(0, (g - r - 8) / 35))
                guard mask > 0 else { continue }
                let light = (0.21 * r + 0.72 * g + 0.07 * b) - 122
                let newComponents = [target.0, target.1, target.2]
                for channel in 0..<3 {
                    let old = Double(pixels[i + channel])
                    let adjusted = max(0, min(255, newComponents[channel] + light)) * a
                    pixels[i + channel] = UInt8((old + (adjusted - old) * mask).rounded())
                }
            }
        }
        return ctx.makeImage() ?? source
    }

    static func containsInstrument(_ p: CGPoint) -> Bool {
        let dx = p.x - origin.x, dy = p.y - origin.y
        let x = dx * cos(angle) + dy * sin(angle)
        let y = -dx * sin(angle) + dy * cos(angle)
        return hypot((x + 9) / 42, y / 31) <= 1 || (29...139).contains(x) && abs(y) < 10
    }
    private static let amplifiers = Dictionary(uniqueKeysWithValues: Amplifier.allCases.compactMap { model in
        load(model.rawValue).map { (model, $0) }
    })
    private static var amplifier: CGImage? { amplifiers[selectedAmplifier] ?? amplifiers[.marshall] }
    static var amplifierFrame: CGRect {
        guard let amplifier else { return CGRect(x: 50, y: 145, width: 91, height: 113) }
        let width: CGFloat = selectedAmplifier.isStack ? 91 : 110
        let height = width * CGFloat(amplifier.height) / CGFloat(amplifier.width)
        return CGRect(x: 50, y: 258 - height, width: width, height: height)
    }
    private static var furColor: CGColor {
        selectedCharacter == .beagle
            ? CGColor(srgbRed: 0.98, green: 0.976, blue: 0.965, alpha: 1)
            : CGColor(srgbRed: 252.0 / 255, green: 241.0 / 255, blue: 232.0 / 255, alpha: 1)
    }

    private static let strummingPaw: CGImage? = {
        guard let paw = BeagleAtlas.sprites["paw"] else { return nil }
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let ctx = CGContext(data: nil, width: paw.width, height: paw.height, bitsPerComponent: 8,
                                  bytesPerRow: 0, space: colorSpace,
                                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue) else { return paw }
        let rect = CGRect(x: 0, y: 0, width: paw.width, height: paw.height)
        ctx.draw(paw, in: rect)
        // Match the torso's warm white while retaining the atlas sprite's outline and alpha.
        ctx.setBlendMode(.multiply)
        ctx.setFillColor(CGColor(srgbRed: 254.0 / 255, green: 243.0 / 255, blue: 234.0 / 255, alpha: 1))
        ctx.fill(rect)
        ctx.setBlendMode(.destinationIn)
        ctx.draw(paw, in: rect)
        return ctx.makeImage() ?? paw
    }()

    static var sleepingHeadCenter: CGPoint {
        let amp = amplifierFrame
        return CGPoint(x: amp.maxX + 37, y: min(204, max(178, amp.minY + amp.height * 0.47)))
    }

    static func drawAmplifier(in ctx: CGContext) {
        guard let amplifier else { return }
        drawImage(amplifier, in: amplifierFrame, ctx: ctx)
    }

    static var cavalierNapHead: CGPoint {
        let amp = amplifierFrame
        return CGPoint(x: amp.maxX + 23, y: amp.maxY - 74)
    }

    static func drawRestingGuitar(in ctx: CGContext) {
        guard let guitar else { return }
        let amp = amplifierFrame
        ctx.saveGState()
        ctx.translateBy(x: amp.minX + 14, y: amp.maxY - 28)
        ctx.rotate(by: -1.19)
        ctx.scaleBy(x: 0.58, y: 0.58)
        drawGuitarImage(guitar, in: ctx)
        ctx.restoreGState()
    }

    static func drawPosePaw(in ctx: CGContext, shoulder: CGPoint, tip: CGPoint, width: CGFloat) {
        let paw = CGMutablePath()
        paw.move(to: shoulder)
        paw.addQuadCurve(to: tip, control: CGPoint(x: shoulder.x, y: tip.y - 9))
        ctx.saveGState()
        ctx.setLineCap(.round)
        ctx.setStrokeColor(poseInk)
        ctx.setLineWidth(width + 3)
        ctx.addPath(paw)
        ctx.strokePath()
        ctx.setStrokeColor(furColor)
        ctx.setLineWidth(width)
        ctx.addPath(paw)
        ctx.strokePath()
        ctx.restoreGState()
    }

    static func drawLiftedPaw(in ctx: CGContext, head: CGPoint, side: CGFloat, sway: CGFloat) {
        let paw = CGMutablePath()
        paw.move(to: CGPoint(x: 11, y: 44))
        paw.addCurve(to: CGPoint(x: 19, y: 72),
                     control1: CGPoint(x: 12, y: 56), control2: CGPoint(x: 16, y: 67))
        paw.addCurve(to: CGPoint(x: 27, y: 67),
                     control1: CGPoint(x: 22, y: 76), control2: CGPoint(x: 27, y: 74))
        paw.addQuadCurve(to: CGPoint(x: 25, y: 44), control: CGPoint(x: 27, y: 55))
        paw.closeSubpath()

        ctx.saveGState()
        ctx.translateBy(x: head.x - sway * 7, y: head.y + side * sway * 3)
        ctx.scaleBy(x: side, y: 1)
        ctx.setFillColor(furColor)
        ctx.setStrokeColor(poseInk)
        ctx.setLineWidth(1.75)
        ctx.setLineJoin(.round)
        ctx.addPath(paw)
        ctx.drawPath(using: .fillStroke)
        ctx.restoreGState()
    }

    private static let poseInk = CGColor(srgbRed: 0.204, green: 0.157, blue: 0.129, alpha: 1)

    // Original pixel centers from the strap editor and the matching guitar silhouettes.
    private static let strapAnchors: [Guitar: (horn: CGPoint, tail: CGPoint)] = [
        .srv: (CGPoint(x: 987.5 / 2172, y: 90.5 / 724), CGPoint(x: 79.5 / 2172, y: 401.5 / 724)),
        .sunburst: (CGPoint(x: 948.5 / 2167, y: 92.5 / 726), CGPoint(x: 0.5 / 2167, y: 339.5 / 726)),
        .black: (CGPoint(x: 1001.5 / 2167, y: 116.5 / 726), CGPoint(x: 0.5 / 2167, y: 339.5 / 726)),
        .skyBlue: (CGPoint(x: 1004.5 / 2164, y: 108.5 / 727), CGPoint(x: 3.5 / 2164, y: 349.5 / 727)),
        .telecaster: (CGPoint(x: 899.5 / 2172, y: 172.5 / 724), CGPoint(x: 0.5 / 2172, y: 391.5 / 724)),
        .teleButterscotchRelic: (CGPoint(x: 348.5 / 1055, y: 18.5 / 333), CGPoint(x: 3.5 / 1055, y: 160.5 / 333)),
        .teleSunburst: (CGPoint(x: 348.5 / 1055, y: 17.5 / 333), CGPoint(x: 3.5 / 1055, y: 160.5 / 333)),
        .teleSunburstRelic: (CGPoint(x: 348.5 / 1056, y: 16.5 / 333), CGPoint(x: 3.5 / 1056, y: 160.5 / 333)),
        .teleAppleRed: (CGPoint(x: 348.5 / 1055, y: 17.5 / 334), CGPoint(x: 3.5 / 1055, y: 160.5 / 334)),
    ]

    private static var currentStrapAnchors: (horn: CGPoint, tail: CGPoint) {
        let model = selectedGuitar
        // The other Silver Sky colors reuse the geometry of the blue guitar.
        let artwork: Guitar = model.family == .silverSky ? .skyBlue : model
        return strapAnchors[artwork] ?? (CGPoint(x: 0.39, y: 0.072), CGPoint(x: 0.017, y: 0.52))
    }

    private static let strapWebbing = load("strap-webbing")

    private static func drawStrap(in ctx: CGContext, shoulder: CGPoint, pin: CGPoint, bandWidth: CGFloat) {
        let dx = pin.x - shoulder.x
        let dy = pin.y - shoulder.y
        let length = hypot(dx, dy)
        guard length > 1 else { return }
        ctx.saveGState()
        ctx.translateBy(x: shoulder.x, y: shoulder.y)
        ctx.rotate(by: atan2(dy, dx))

        let band = CGRect(x: -1, y: -bandWidth / 2, width: length + 1, height: bandWidth)
        ctx.setFillColor(CGColor(gray: 0.18, alpha: 1))
        ctx.fill(band)
        if let strapWebbing {
            drawImage(strapWebbing, in: band, ctx: ctx)
        }
        ctx.setStrokeColor(CGColor(gray: 0.07, alpha: 1))
        ctx.setLineWidth(0.9)
        ctx.stroke(band)
        ctx.setStrokeColor(CGColor(gray: 0.07, alpha: 1))
        ctx.setLineWidth(0.9)
        let tabWidth = bandWidth * 0.86
        let tabLength = min(12, length * 0.65)
        let tab = CGRect(x: length - tabLength + 3, y: -tabWidth / 2, width: tabLength, height: tabWidth)
        let leather = CGPath(roundedRect: tab, cornerWidth: 2.4, cornerHeight: 2.4, transform: nil)
        ctx.setFillColor(CGColor(srgbRed: 0.23, green: 0.18, blue: 0.14, alpha: 1))
        ctx.addPath(leather)
        ctx.drawPath(using: .fillStroke)

        let seam = tab.insetBy(dx: 1.1, dy: 1)
        ctx.setStrokeColor(CGColor(srgbRed: 0.66, green: 0.55, blue: 0.40, alpha: 0.9))
        ctx.setLineWidth(0.55)
        ctx.setLineDash(phase: 0, lengths: [1.1, 0.75])
        ctx.addPath(CGPath(roundedRect: seam, cornerWidth: 1.5, cornerHeight: 1.5, transform: nil))
        ctx.strokePath()
        ctx.setFillColor(CGColor(srgbRed: 0.87, green: 0.72, blue: 0.43, alpha: 1))
        ctx.fillEllipse(in: CGRect(x: length - 1.3, y: -1.3, width: 2.6, height: 2.6))
        ctx.restoreGState()
    }

    private static func playingStrapPin(_ anchor: CGPoint, image: CGImage) -> CGPoint {
        let imageHeight = width * CGFloat(image.height) / CGFloat(image.width)
        return point(left + width * anchor.x, -31 + imageHeight * anchor.y)
    }

    private static func rearPlayingShoulder(_ head: CGPoint) -> CGPoint {
        CGPoint(x: head.x - 14, y: head.y + 52)
    }

    static func drawRearPlayingStrap(in ctx: CGContext, head: CGPoint) {
        guard selectedCharacter == .cavalier, let guitar else { return }
        let pin = playingStrapPin(currentStrapAnchors.tail, image: guitar)
        drawStrap(in: ctx, shoulder: rearPlayingShoulder(head), pin: pin,
                  bandWidth: 8.3)
    }

    private static func drawFrontPlayingStrap(in ctx: CGContext, head: CGPoint, image: CGImage) {
        let anchors = currentStrapAnchors
        let horn = playingStrapPin(anchors.horn, image: image)
        drawStrap(in: ctx, shoulder: CGPoint(x: head.x + 27, y: head.y + 46), pin: horn,
                  bandWidth: 8.3)
    }

    static func drawLiftedGuitar(in ctx: CGContext, head: CGPoint, sway: CGFloat,
                                 drawDog: () -> Void, drawFrontPaws: () -> Void, drawHead: () -> Void) {
        guard let guitar else { drawDog(); drawFrontPaws(); drawHead(); return }
        let guitarScale: CGFloat = 0.88
        let guitarAngle = -0.42 - sway * 0.33
        let imageHeight = width * CGFloat(guitar.height) / CGFloat(guitar.width)
        let leftShoulder = CGPoint(x: head.x - 16, y: head.y + 27.5)
        let rightShoulder = CGPoint(x: head.x + 13, y: head.y + 28.5)

        // Approximate the center of mass near the bridge. Most of the weight is in the body.
        let centerOfMass = CGPoint(x: left + width * 0.245, y: -31 + imageHeight * 0.56)
        let cosAngle = cos(guitarAngle) * guitarScale
        let sinAngle = sin(guitarAngle) * guitarScale
        func rotatedOffset(fromMass local: CGPoint) -> CGPoint {
            let x = local.x - centerOfMass.x
            let y = local.y - centerOfMass.y
            return CGPoint(x: x * cosAngle - y * sinAngle, y: x * sinAngle + y * cosAngle)
        }
        func pinOffset(_ anchor: CGPoint) -> CGPoint {
            rotatedOffset(fromMass: CGPoint(x: left + width * anchor.x, y: -31 + imageHeight * anchor.y))
        }
        let anchors = currentStrapAnchors
        let tailOffset = pinOffset(anchors.tail)
        let hornOffset = pinOffset(anchors.horn)

        // Each visible span takes the shortest route to its pin. Subtracting the pin offsets
        // from the shoulders gives the foci of the fixed-length strap ellipse for the mass.
        let leftFocus = CGPoint(x: leftShoulder.x - tailOffset.x, y: leftShoulder.y - tailOffset.y)
        let rightFocus = CGPoint(x: rightShoulder.x - hornOffset.x, y: rightShoulder.y - hornOffset.y)
        let dx = (rightFocus.x - leftFocus.x) / 2
        let dy = (rightFocus.y - leftFocus.y) / 2
        // The calibrated shoulder points start high behind the head, so this span
        // includes the fabric hidden by the head before the strap reaches the guitar.
        let halfLength = max(56, hypot(dx, dy) + 0.5)
        // Horizontal inertia tilts the effective downward direction while the dog moves.
        // The support point of the ellipse in that direction keeps both spans taut.
        let pull = -sway * 0.35
        let gx = sin(pull)
        let gy = cos(pull)
        let minorSquared = halfLength * halfLength - dx * dx - dy * dy
        let projection = dx * gx + dy * gy
        let support = sqrt(minorSquared + projection * projection)
        let mass = CGPoint(x: (leftFocus.x + rightFocus.x) / 2 + (minorSquared * gx + dx * projection) / support,
                           y: (leftFocus.y + rightFocus.y) / 2 + (minorSquared * gy + dy * projection) / support)
        let originOffset = rotatedOffset(fromMass: .zero)
        let guitarOrigin = CGPoint(x: mass.x + originOffset.x, y: mass.y + originOffset.y)
        let tailPin = CGPoint(x: mass.x + tailOffset.x, y: mass.y + tailOffset.y)
        let hornPin = CGPoint(x: mass.x + hornOffset.x, y: mass.y + hornOffset.y)
        drawStrap(in: ctx, shoulder: leftShoulder, pin: tailPin, bandWidth: 8.6)
        drawDog()
        ctx.saveGState()
        ctx.translateBy(x: guitarOrigin.x, y: guitarOrigin.y)
        ctx.rotate(by: guitarAngle)
        ctx.scaleBy(x: guitarScale, y: guitarScale)
        drawGuitarImage(guitar, in: ctx)
        ctx.restoreGState()

        // The lifted paws and the near strap are in front of the guitar. Punch out the
        // head silhouette from this overlay so the strap can pass under the face and ears.
        ctx.saveGState()
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        drawFrontPaws()
        drawStrap(in: ctx, shoulder: rightShoulder, pin: hornPin, bandWidth: 8.6)
        ctx.saveGState()
        ctx.setBlendMode(.destinationOut)
        drawHead()
        ctx.restoreGState()
        ctx.endTransparencyLayer()
        ctx.restoreGState()
    }

    static let standingBodyHeight: CGFloat = 1.59

    static func partWidth(_ key: String) -> CGFloat {
        switch key {
        case "body": return 0.67
        case "head": return 1.08
        default: return 1.02
        }
    }

    static func drawImage(_ image: CGImage, in rect: CGRect, ctx: CGContext) {
        ctx.saveGState()
        ctx.translateBy(x: rect.minX, y: rect.maxY)
        ctx.scaleBy(x: 1, y: -1)
        ctx.draw(image, in: CGRect(origin: .zero, size: rect.size))
        ctx.restoreGState()
    }

    private static func point(_ x: CGFloat, _ y: CGFloat) -> CGPoint {
        CGPoint(x: origin.x + x * cos(angle) - y * sin(angle),
                y: origin.y + x * sin(angle) + y * cos(angle))
    }

    private static func roundedEnd(_ path: CGMutablePath) {
        path.addCurve(to: CGPoint(x: -0.2, y: 0.3), control1: CGPoint(x: -4.6, y: 5.7), control2: CGPoint(x: -3.4, y: 1.7))
        path.addCurve(to: CGPoint(x: 7.4, y: 6.4), control1: CGPoint(x: 3.7, y: -1.4), control2: CGPoint(x: 7.6, y: 1.8))
        path.addCurve(to: CGPoint(x: -4, y: 15.6), control1: CGPoint(x: 7.2, y: 10.7), control2: CGPoint(x: 3.2, y: 15.9))
    }

    private static func paintArm(_ path: CGPath, ctx: CGContext, fretX: CGFloat, frontDepth: CGFloat? = nil) {
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        ctx.rotate(by: angle)
        ctx.translateBy(x: fretX, y: 0)
        if let frontDepth {
            ctx.clip(to: CGRect(x: -24, y: -24, width: 48, height: 24 + frontDepth))
        }
        ctx.setFillColor(furColor)
        ctx.setStrokeColor(CGColor(red: 0.15, green: 0.13, blue: 0.12, alpha: 1))
        ctx.setLineWidth(1.45)
        ctx.setLineCap(.round)
        ctx.setLineJoin(.round)
        ctx.addPath(path)
        ctx.fillPath()
        ctx.addPath(path)
        ctx.strokePath()
        ctx.restoreGState()
    }

    private static func drawGuitarImage(_ guitar: CGImage, in ctx: CGContext) {
        drawImage(guitar, in: CGRect(x: left, y: -31, width: width,
                                    height: width * CGFloat(guitar.height) / CGFloat(guitar.width)), ctx: ctx)
    }

    static func drawHeadLayer(in ctx: CGContext, center: CGPoint, cutout: (() -> Void)? = nil,
                              drawPart: () -> Void) {
        guard let guitar else { drawPart(); return }
        ctx.saveGState()
        ctx.clip(to: CGRect(x: center.x - 105, y: center.y - 75, width: 210, height: 185))
        ctx.beginTransparencyLayer(auxiliaryInfo: nil)
        drawPart()
        // Mask the guitar and, for the front ear, the fretting arm and hand.
        ctx.saveGState()
        ctx.setBlendMode(.destinationOut)
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        ctx.rotate(by: angle)
        drawGuitarImage(guitar, in: ctx)
        ctx.restoreGState()
        cutout?()
        ctx.restoreGState()
        ctx.endTransparencyLayer()
        ctx.restoreGState()
    }

    private static func fretX(for motion: Motion) -> CGFloat {
        // The cutaway ends at a different fraction of the image on each guitar family.
        let bodyEnd: CGFloat
        switch selectedGuitar.family {
        case .strat: bodyEnd = 0.345
        case .silverSky: bodyEnd = 0.335
        case .tele: bodyEnd = 0.355
        }
        let t = max(0, min(1, motion.fret))
        let reach = max(0, 1 - 2 * t)
        return left + width * (0.47 + t * 0.30 - (0.47 - bodyEnd) * reach * reach)
    }

    static func drawFrettingArm(in ctx: CGContext, head: CGPoint, motion: Motion, masking: Bool = false) {
        let fretX = fretX(for: motion)
        let dx = head.x + 16 - origin.x
        let dy = head.y + 57 - origin.y
        let sx = dx * cos(angle) + dy * sin(angle) - fretX
        let sy = -dx * sin(angle) + dy * cos(angle)
        let arm = CGMutablePath()
        arm.move(to: CGPoint(x: sx, y: sy))
        arm.addCurve(to: CGPoint(x: -5.25, y: 10.5),
                     control1: CGPoint(x: sx + (-6 - sx) * 0.29, y: sy + 12),
                     control2: CGPoint(x: -15.25, y: 14.67))

        // Drawing both edges around one centerline keeps the arm from folding over itself.
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        ctx.rotate(by: angle)
        ctx.translateBy(x: fretX, y: 0)
        ctx.setLineCap(.butt)
        ctx.setStrokeColor(CGColor(red: 0.15, green: 0.13, blue: 0.12, alpha: 1))
        ctx.setLineWidth(11.85)
        ctx.addPath(arm)
        ctx.strokePath()
        if !masking {
            ctx.setStrokeColor(furColor)
            ctx.setLineWidth(8.95)
            ctx.addPath(arm)
            ctx.strokePath()
        }
        ctx.restoreGState()
    }

    private static func frettingHandFrontDepth(_ motion: Motion) -> CGFloat? {
        let reach = min(1, max(0, 1 - motion.fret / 0.24))
        return reach > 0 ? 17 - 10 * reach * reach : nil
    }

    static func drawFrettingHand(in ctx: CGContext, motion: Motion, behindGuitar: Bool = false) {
        let frontDepth = frettingHandFrontDepth(motion)
        if behindGuitar && frontDepth == nil { return }
        let hand = CGMutablePath()
        hand.move(to: CGPoint(x: -8, y: 6))
        roundedEnd(hand)
        paintArm(hand, ctx: ctx, fretX: fretX(for: motion), frontDepth: behindGuitar ? nil : frontDepth)
    }

    static func draw(in ctx: CGContext, head: CGPoint, motion: Motion, now: CFTimeInterval) {
        guard let guitar, let paw = (selectedCharacter == .beagle ? BeagleAtlas.sprites["paw"] : strummingPaw) else { return }
        drawFrettingArm(in: ctx, head: head, motion: motion)
        // At the body-side frets the palm passes behind the pickguard and cutaway.
        drawFrettingHand(in: ctx, motion: motion, behindGuitar: true)
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        ctx.rotate(by: angle)
        drawGuitarImage(guitar, in: ctx)
        ctx.restoreGState()

        drawFrettingHand(in: ctx, motion: motion)

        let tip = point(strumX, motion.strum(now) * 9)
        let armDX = head.x - 23 - tip.x
        let armDY = head.y + 55 - tip.y
        ctx.saveGState()
        ctx.translateBy(x: tip.x, y: tip.y)
        ctx.rotate(by: atan2(armDY, armDX))
        drawImage(paw, in: CGRect(x: -8, y: -9, width: hypot(armDX, armDY) + 12, height: 18), ctx: ctx)
        ctx.restoreGState()

        if selectedCharacter == .cavalier {
            drawFrontPlayingStrap(in: ctx, head: head, image: guitar)
        }
    }

    static func drawComboImpacts(in ctx: CGContext, motion: Motion, now: CFTimeInterval) {
        guard comboEffects else { return }
        for impact in motion.impacts {
            let progress = CGFloat((now - impact.time) / Motion.sparkLifetime)
            guard progress >= 0, progress < 1 else { continue }
            let center = point(strumX - 3, impact.direction * 6)
            let fade = pow(1 - progress, 2)
            ctx.saveGState()
            ctx.translateBy(x: center.x, y: center.y)
            if impact.hits >= 16 {
                ctx.saveGState()
                ctx.rotate(by: angle)
                ctx.setAlpha(fade * 0.75)
                let rx = 12 + progress * 46
                let ry = 7 + progress * 25
                let ring = CGRect(x: -rx, y: -ry, width: rx * 2, height: ry * 2)
                ctx.setStrokeColor(CGColor(srgbRed: 0.57, green: 0.23, blue: 0.94, alpha: 1))
                ctx.setLineWidth(3)
                ctx.strokeEllipse(in: ring)
                ctx.setStrokeColor(CGColor(srgbRed: 0.98, green: 0.86, blue: 1, alpha: 1))
                ctx.setLineWidth(0.9)
                ctx.strokeEllipse(in: ring)
                ctx.restoreGState()
            }

            ctx.setAlpha(fade)
            ctx.rotate(by: CGFloat(impact.hits) * 0.47)
            ctx.setLineCap(.round)
            ctx.setLineWidth(2.5)
            ctx.setStrokeColor(CGColor(srgbRed: 1, green: 0.49, blue: 0.19, alpha: 1))
            for i in 0..<(impact.hits >= 12 ? 8 : 5) {
                let ray = CGFloat(i) * 2.4
                let distance = 4 + progress * CGFloat(24 + i * 2)
                let end = distance + (1 - progress) * CGFloat(4 + (i % 3) * 3)
                ctx.move(to: CGPoint(x: cos(ray) * distance, y: sin(ray) * distance))
                ctx.addLine(to: CGPoint(x: cos(ray) * end, y: sin(ray) * end))
            }
            ctx.strokePath()
            ctx.scaleBy(x: 1 - progress, y: 1 - progress)
            ctx.setFillColor(CGColor(srgbRed: 1, green: 0.95, blue: 0.81, alpha: 1))
            let points = [CGPoint(x: -12, y: 0), CGPoint(x: -2, y: -2), CGPoint(x: 0, y: -9),
                          CGPoint(x: 2, y: -2), CGPoint(x: 12, y: 0), CGPoint(x: 2, y: 2),
                          CGPoint(x: 0, y: 9), CGPoint(x: -2, y: 2)]
            ctx.addLines(between: points)
            ctx.closePath()
            ctx.fillPath()
            ctx.restoreGState()
        }
    }

    static func drawComboCounter(in ctx: CGContext, motion: Motion, now: CFTimeInterval) {
        let age = motion.comboAge(now)
        let hits = motion.comboHits
        guard comboEffects, hits >= 8, age >= 0, age < 1.25 else { return }
        ctx.saveGState()
        ctx.translateBy(x: 344, y: 85)
        ctx.rotate(by: -0.12)
        let pop = 1 + 0.16 * max(0, 1 - age / 0.14)
        ctx.scaleBy(x: pop, y: pop)
        ctx.setAlpha(min(1, (1.25 - age) / 0.30))

        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
        let number = NSAttributedString(string: String(hits), attributes: [
            .font: NSFont.systemFont(ofSize: 26, weight: .black),
            .foregroundColor: hits >= 20 ? NSColor(srgbRed: 0.88, green: 0.62, blue: 1, alpha: 1)
                                         : NSColor(srgbRed: 1, green: 0.75, blue: 0.37, alpha: 1)
        ])
        let label = NSAttributedString(string: "HIT", attributes: [
            .font: NSFont.systemFont(ofSize: 14, weight: .black),
            .foregroundColor: NSColor(srgbRed: 1, green: 0.95, blue: 0.83, alpha: 1)
        ])
        let labelX = -label.size().width
        number.draw(at: CGPoint(x: labelX - 4 - number.size().width, y: 0))
        label.draw(at: CGPoint(x: labelX, y: 11))
        NSGraphicsContext.restoreGraphicsState()
        ctx.restoreGState()
    }
}
