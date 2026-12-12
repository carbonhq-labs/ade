import SwiftUI
import UIKit
import XCTest
@testable import Carbon

final class CarbonFontTests: XCTestCase {
    func testBundleRegistersCarbonSansWeights() {
        for weight in ["Regular", "Medium", "SemiBold", "Bold"] {
            let font = UIFont(name: "CarbonSansVariable-\(weight)", size: 17)
            XCTAssertEqual(font?.familyName, "Carbon Sans Variable", weight)
        }
    }

    @MainActor
    func testBodyFontScalesWithDynamicType() throws {
        let text = Text("Connect a server").font(Theme.Font.body)
        let standard = ImageRenderer(content: text.dynamicTypeSize(.large))
        let accessible = ImageRenderer(content: text.dynamicTypeSize(.accessibility2))
        XCTAssertGreaterThan(
            try XCTUnwrap(accessible.uiImage).size.height,
            try XCTUnwrap(standard.uiImage).size.height
        )
    }
}
