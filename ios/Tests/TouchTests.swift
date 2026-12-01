import XCTest

final class TouchTests: XCTestCase {
    func testDictationKeyboard() throws {
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "org.kotoba.ios")
        app.launchArguments = ["--ios-qa", "r2-dictation"]
        if ProcessInfo.processInfo.environment["KOTOBA_QA_COMPACT"] == "1" {
            app.launchArguments.append("--ios-qa-compact")
        }
        app.launch()
        let input = app.textFields.firstMatch
        XCTAssertTrue(input.waitForExistence(timeout: 12))
        input.tap()
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 6))
        let visible = NSPredicate { _, _ in keyboard.frame.minY < app.frame.maxY - 150 }
        let opening = XCTNSPredicateExpectation(predicate: visible, object: keyboard)
        XCTAssertEqual(XCTWaiter.wait(for: [opening], timeout: 6), .completed, "Enable the simulator software keyboard")
        XCTAssertTrue(app.textFields["听写键盘就绪"].waitForExistence(timeout: 12))
        let hint = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "提示")).firstMatch
        hint.tap()
        XCTAssertTrue(app.textFields["听写布局已验证"].waitForExistence(timeout: 8))
        let check = app.buttons["核对答案"]
        XCTAssertTrue(check.isHittable)
        XCTAssertLessThan(input.frame.maxY, check.frame.minY)
        XCTAssertLessThan(check.frame.maxY, keyboard.frame.minY)
        let shot = XCTAttachment(data: XCUIScreen.main.screenshot().pngRepresentation, uniformTypeIdentifier: "public.png")
        shot.name = "r2-dictation.png"
        shot.lifetime = .keepAlways
        add(shot)
        app.buttons["重听"].tap()
        input.typeText("abc")
        XCTAssertTrue(check.isHittable)
        XCTAssertLessThan(check.frame.maxY, keyboard.frame.minY)
        check.tap()
        let retype = app.textFields.matching(NSPredicate(format: "placeholderValue BEGINSWITH %@", "再写一遍")).firstMatch
        XCTAssertTrue(retype.waitForExistence(timeout: 6))
    }
}
