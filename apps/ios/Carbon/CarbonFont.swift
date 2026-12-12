import SwiftUI

#if os(macOS)
import CoreText
#endif

enum CarbonFont {
    private static let name = "CarbonSansVariable-Regular"

    #if os(macOS)
    private static let register: Void = {
        guard let url = Bundle.main.url(forResource: "CarbonSansVariable", withExtension: "ttf") else { return }
        CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
    }()
    #endif

    static func text(_ size: CGFloat, relativeTo style: Font.TextStyle = .body) -> Font {
        #if os(macOS)
        _ = register
        return .custom(name, fixedSize: size)
        #else
        return .custom(name, size: size, relativeTo: style)
        #endif
    }
}
