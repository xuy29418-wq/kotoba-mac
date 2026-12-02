import XCTest

final class TouchTests: XCTestCase {
    func testNativeBrowseSearchAndResume() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("System tab accessory requires iOS 26") }
        let app = XCUIApplication(bundleIdentifier: "org.kotoba.ios")
        app.launchArguments = ["--ios-qa", "native-tabs"]
        app.launch()
        let mini = app.buttons["mini-study"]
        XCTAssertTrue(mini.waitForExistence(timeout: 12))
        let title = mini.label
        for tab in ["bookshelf", "reader", "analytics", "home", "bookshelf"] {
            app.buttons["tab-" + tab].tap()
            XCTAssertTrue(mini.waitForExistence(timeout: 5))
            XCTAssertEqual(mini.label, title)
        }
        app.buttons["tab-search"].tap()
        let cancel = app.webViews.buttons["取消"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 6))
        XCTAssertFalse(mini.isHittable)
        cancel.tap()
        XCTAssertTrue(mini.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["tab-bookshelf"].isSelected)
        mini.tap()
        let back = app.webViews.buttons["返回"]
        XCTAssertTrue(back.waitForExistence(timeout: 6))
        XCTAssertFalse(mini.isHittable)
        back.tap()
        XCTAssertTrue(mini.waitForExistence(timeout: 6))
        XCTAssertTrue(app.buttons["tab-bookshelf"].isSelected)
    }

    func testNativeBookshelfAndSettingsMenus() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("Liquid Glass requires iOS 26") }
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "org.kotoba.ios")
        app.launchArguments = ["--ios-qa", "native-tabs"]
        app.launch()
        let shelf = app.buttons["tab-bookshelf"]
        XCTAssertTrue(shelf.waitForExistence(timeout: 12))
        XCTAssertFalse(app.buttons["我的词书"].isHittable)
        XCTAssertFalse(app.buttons["切换词书"].isHittable)
        XCTAssertFalse(app.buttons["外观"].isHittable)
        shelf.tap()
        let add = app.buttons["添加词书"]
        XCTAssertTrue(add.waitForExistence(timeout: 5))
        add.tap()
        XCTAssertTrue(app.buttons["新建空词书"].isHittable)
        app.buttons["导入词书"].tap()
        XCTAssertTrue(app.webViews.staticTexts["导入词书"].firstMatch.waitForExistence(timeout: 5))
        app.webViews.buttons["关闭"].tap()

        add.tap()
        app.buttons["新建空词书"].tap()
        let name = app.webViews.textFields.firstMatch
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        name.tap()
        name.typeText("Pass 2")
        app.webViews.buttons["保存"].tap()
        let more = app.buttons["更多词书操作"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        for action in ["词库听学", "双语听写", "设为当前在学", "置顶", "编辑词书", "导出 JSON", "归档", "删除词书"] {
            XCTAssertTrue(app.buttons[action].exists, action)
        }
        app.buttons["置顶"].tap()
        more.tap()
        XCTAssertTrue(app.buttons["取消置顶"].waitForExistence(timeout: 5))
        app.buttons["编辑词书"].tap()
        XCTAssertTrue(name.waitForExistence(timeout: 5))
        XCTAssertEqual(name.value as? String, "Pass 2")
        app.webViews.buttons["关闭"].tap()
        app.buttons["返回词书"].tap()

        app.buttons["tab-analytics"].tap()
        let settings = app.buttons["偏好设置"]
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
        settings.tap()
        XCTAssertTrue(app.webViews.staticTexts["界面外观"].firstMatch.waitForExistence(timeout: 5))
        app.buttons["返回"].firstMatch.tap()
        XCTAssertTrue(settings.waitForExistence(timeout: 5))
    }

    func testLexiconListeningAndQueue() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("Native menus require iOS 26") }
        continueAfterFailure = false
        let app = XCUIApplication(bundleIdentifier: "org.kotoba.ios")
        app.launchArguments = ["--ios-qa", "native-tabs"]
        app.launch()
        let shelf = app.buttons["tab-bookshelf"]
        XCTAssertTrue(shelf.waitForExistence(timeout: 12))
        shelf.tap()
        let scope = app.webViews.buttons["全部词条"]
        XCTAssertTrue(scope.waitForExistence(timeout: 5))
        scope.tap()
        let listen = app.buttons["听学"]
        XCTAssertTrue(listen.waitForExistence(timeout: 5))
        listen.tap()
        let queue = app.webViews.switches["队列"]
        XCTAssertTrue(queue.waitForExistence(timeout: 5))
        XCTAssertTrue(app.webViews.buttons["播放"].isHittable)
        app.webViews.buttons["下一个"].tap()
        app.webViews.buttons["上一个"].tap()
        queue.tap()
        XCTAssertTrue(app.webViews.switches["顺序"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.webViews.switches["顺序"].isHittable)
        queue.tap()
        app.webViews.buttons["选项"].tap()
        XCTAssertTrue(app.webViews.staticTexts["词间停顿"].exists)
        app.webViews.buttons["关闭"].tap()
        let more = app.buttons["更多词库操作"]
        XCTAssertTrue(more.waitForExistence(timeout: 5))
        more.tap()
        XCTAssertTrue(app.buttons["新建词条"].isHittable)
        XCTAssertTrue(app.buttons["导出 TSV"].isHittable)
    }

    func testScrollMinimizesAndRestoresNativeAccessory() throws {
        guard #available(iOS 26.0, *) else { throw XCTSkip("System tab minimization requires iOS 26") }
        let app = XCUIApplication(bundleIdentifier: "org.kotoba.ios")
        app.launchArguments = ["--ios-qa", "native-scroll"]
        app.launch()
        XCTAssertTrue(app.buttons["返回词书"].waitForExistence(timeout: 12))
        let mini = app.buttons["mini-study"]
        XCTAssertTrue(mini.waitForExistence(timeout: 5))
        let expanded = mini.frame.midY
        let web = app.webViews.firstMatch
        let lower = web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.78))
        let middle = web.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.45))
        lower.press(forDuration: 0.05, thenDragTo: middle)
        let collapsed = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            mini.frame.midY > expanded + 18
        }, object: mini)
        XCTAssertEqual(XCTWaiter.wait(for: [collapsed], timeout: 5), .completed)
        middle.press(forDuration: 0.05, thenDragTo: lower, withVelocity: .fast, thenHoldForDuration: 0)
        let restored = XCTNSPredicateExpectation(predicate: NSPredicate { _, _ in
            abs(mini.frame.midY - expanded) < 6
        }, object: mini)
        XCTAssertEqual(XCTWaiter.wait(for: [restored], timeout: 5), .completed)
    }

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
        XCTAssertFalse(app.webViews.buttons["重听原声"].isHittable)
        app.buttons["重听"].tap()
        input.typeText("abc")
        XCTAssertTrue(check.isHittable)
        XCTAssertLessThan(check.frame.maxY, keyboard.frame.minY)
        check.tap()
        let retype = app.textFields.matching(NSPredicate(format: "placeholderValue BEGINSWITH %@", "再写一遍")).firstMatch
        XCTAssertTrue(retype.waitForExistence(timeout: 6))
    }
}
