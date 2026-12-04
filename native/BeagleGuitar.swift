import AppKit
import ImageIO
import QuartzCore

enum BeagleGuitar {
    private static let setting = "KuroCat.BeagleGuitar"
    static var enabled: Bool {
        get { UserDefaults.standard.object(forKey: setting) as? Bool ?? true }
        set { UserDefaults.standard.set(newValue, forKey: setting) }
    }

    static let skin: SkinSpec = {
        var skin = SkinSpec.builtIn(.classicBlack)
        skin.id = "local:beagle-guitar"
        skin.name = "查理王吉他手"
        skin.renderStyle = .beagle
        return skin
    }()

    static func badgeAnchor(for key: PhysicalKey) -> CGPoint {
        let position = KeyboardLayout.lookup[key.visualKey]?.normalizedCenter ?? CGPoint(x: 0.5, y: 0.5)
        return CGPoint(x: 58 + position.x * 58, y: 186 + position.y * 47)
    }
    private static let angle: CGFloat = -0.32
    private static let origin = CGPoint(x: 182, y: 227)
    private static let width: CGFloat = 188
    private static let left: CGFloat = -49
    private static let strumX = left + width * 0.223

    enum Reaction {
        case idle, angry, singing
    }

    struct Motion {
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
            impacts.removeAll { time - $0.time >= 0.36 }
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

    static let parts: [String: CGImage] = {
        let files: [(String, String, CGFloat)] = [
            ("head", "head", 3.6), ("earR", "ear-left", 3.35), ("earL", "ear-right", 3.33), ("body", "body", 0)
        ]
        var images: [String: CGImage] = [:]
        for (key, file, stroke) in files {
            if let image = load(file, subdirectory: "BeagleGuitar/Cavalier") {
                images[key] = stroke > 0 ? outlined(image, radius: stroke) : image
            }
        }
        return images
    }()
    private static let guitar = load("stratocaster-sunburst")
    private static let amplifier = load("marshall-stack")
    private static let furColor = CGColor(srgbRed: 252.0 / 255, green: 241.0 / 255, blue: 232.0 / 255, alpha: 1)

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

    static func drawAmplifier(in ctx: CGContext) {
        guard let amplifier else { return }
        let width: CGFloat = 91
        let height = width * CGFloat(amplifier.height) / CGFloat(amplifier.width)
        drawImage(amplifier, in: CGRect(x: 50, y: 258 - height, width: width, height: height), ctx: ctx)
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

    private static func paintArm(_ path: CGPath, ctx: CGContext, fretX: CGFloat) {
        ctx.saveGState()
        ctx.translateBy(x: origin.x, y: origin.y)
        ctx.rotate(by: angle)
        ctx.translateBy(x: fretX, y: 0)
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
        left + width * (0.47 + motion.fret * 0.30)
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

    static func drawFrettingHand(in ctx: CGContext, motion: Motion) {
        let hand = CGMutablePath()
        hand.move(to: CGPoint(x: -8, y: 6))
        roundedEnd(hand)
        paintArm(hand, ctx: ctx, fretX: fretX(for: motion))
    }

    static func draw(in ctx: CGContext, head: CGPoint, motion: Motion, now: CFTimeInterval) {
        guard let guitar, let paw = strummingPaw else { return }
        drawFrettingArm(in: ctx, head: head, motion: motion)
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

        for impact in motion.impacts {
            let progress = CGFloat((now - impact.time) / 0.36)
            guard progress >= 0, progress < 1 else { continue }
            let center = point(strumX - 3, impact.direction * 6)
            let fade = pow(1 - progress, 2)
            ctx.saveGState()
            ctx.translateBy(x: center.x, y: center.y)
            if impact.hits >= 20 {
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
        guard hits >= 12, age >= 0, age < 1.1 else { return }
        ctx.saveGState()
        ctx.translateBy(x: 53, y: 85)
        ctx.rotate(by: -0.12)
        let pop = 1 + 0.16 * max(0, 1 - age / 0.14)
        ctx.scaleBy(x: pop, y: pop)
        ctx.setAlpha(min(1, (1.1 - age) / 0.28))

        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(cgContext: ctx, flipped: true)
        let number = NSAttributedString(string: String(hits), attributes: [
            .font: NSFont.systemFont(ofSize: 26, weight: .black),
            .foregroundColor: hits >= 20 ? NSColor(srgbRed: 0.88, green: 0.62, blue: 1, alpha: 1)
                                         : NSColor(srgbRed: 1, green: 0.75, blue: 0.37, alpha: 1),
            .strokeColor: NSColor(srgbRed: 0.145, green: 0.08, blue: 0.18, alpha: 1),
            .strokeWidth: -8
        ])
        let label = NSAttributedString(string: "HIT", attributes: [
            .font: NSFont.systemFont(ofSize: 14, weight: .black),
            .foregroundColor: NSColor(srgbRed: 1, green: 0.95, blue: 0.83, alpha: 1),
            .strokeColor: NSColor(srgbRed: 0.145, green: 0.08, blue: 0.18, alpha: 1),
            .strokeWidth: -9
        ])
        number.draw(at: .zero)
        label.draw(at: CGPoint(x: number.size().width + 4, y: 11))
        NSGraphicsContext.restoreGraphicsState()
        ctx.restoreGState()
    }
}
