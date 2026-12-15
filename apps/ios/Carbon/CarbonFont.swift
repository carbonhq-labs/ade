import SwiftUI

enum CarbonFont {
    private static let name = "CarbonSansVariable-Regular"

    static func text(_ size: CGFloat, relativeTo style: Font.TextStyle = .body) -> Font {
        return .custom(name, size: size, relativeTo: style)
    }
}
