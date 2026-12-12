import XCTest
@testable import Carbon

final class AgentTests: XCTestCase {
    func testGenericAgentsDoNotOfferNativeStancesOrFastMode() {
        XCTAssertFalse(Picks.offersStances("acp:devin"))
        XCTAssertFalse(Picks.honours("acp:devin", "plan"))
        XCTAssertFalse(Picks.offersFast("acp:devin", nil))
        XCTAssertTrue(Picks.offersStances("claude_code"))
        XCTAssertTrue(Picks.honours("codex", "manual"))
        XCTAssertFalse(Picks.honours("codex", "plan"))
    }

    func testVibeUsesNativeControls() {
        XCTAssertFalse(Picks.isAcp("vibe"))
        XCTAssertTrue(Picks.offersStances("vibe"))
        XCTAssertFalse(Picks.honours("vibe", "plan"))
        XCTAssertEqual(Picks.stanceFor("vibe", "plan"), "manual")
        XCTAssertEqual(Picks.stanceFor("vibe", "dontAsk"), "auto")
        XCTAssertFalse(Picks.offersFast("vibe", nil))
    }

    func testGenericPreferencesStayOnTheirServer() {
        let first = UUID()
        let second = UUID()
        XCTAssertNotEqual(Picks.preferenceKey("acp:custom", server: first), Picks.preferenceKey("acp:custom", server: second))
        XCTAssertEqual(Picks.preferenceKey("codex", server: first), Picks.preferenceKey("codex", server: second))
    }

    func testRawAgentOptionsPreserveVendorValuesAndCategories() throws {
        let data = Data(#"[{"id":"thinking","name":"Thinking","category":"thought_level","currentValue":"off","options":[{"value":"off","name":"Off"},{"value":"minimal","name":"Minimal"},{"value":"adaptive","name":"Adaptive"}]},{"id":"vendor-setting","category":"vendor/custom","options":null}]"#.utf8)
        let options = try JSONDecoder().decode([AgentOption].self, from: data)
        XCTAssertEqual(options[0].options.map(\.value), ["off", "minimal", "adaptive"])
        XCTAssertEqual(options[0].value("adaptive"), "adaptive")
        XCTAssertEqual(options[0].value("obsolete"), "off")
        XCTAssertEqual(options[1].category, "vendor/custom")
        XCTAssertEqual(options[1].name, "vendor-setting")
        XCTAssertTrue(options[1].options.isEmpty)
        XCTAssertNil(options[0].pendingValue)
        XCTAssertNil(options[0].rejection)
    }

    func testRejectedPendingChoiceDoesNotReplaceAcknowledgedValue() throws {
        let data = Data(#"{"id":"mode","name":"Mode","currentValue":"code","pendingValue":"plan","rejection":"Plan is unavailable","options":[]}"#.utf8)
        let option = try JSONDecoder().decode(AgentOption.self, from: data)
        XCTAssertEqual(option.currentValue, "code")
        XCTAssertEqual(option.pendingValue, "plan")
        XCTAssertEqual(option.rejection, "Plan is unavailable")
        XCTAssertTrue(option.options.isEmpty)
    }

    func testGenericSessionSurvivesIndexDecoding() throws {
        let data = Data(#"{"sessionId":"s","harness":"acp:future-agent","cwd":"/repo","projectPath":"/repo","title":"Task","model":"vendor/model","permissionMode":"bypassPermissions","status":"completed","modified":"2026-11-15T00:00:00Z","agentConfig":{"thinking":"adaptive"}}"#.utf8)
        let item = try JSONDecoder().decode(SessionItem.self, from: data)
        XCTAssertEqual(item.harness, "acp:future-agent")
        XCTAssertEqual(item.model, "vendor/model")
    }

    func testChecklistUpdatesInPlaceAndSurvivesCollapse() throws {
        let data = Data(#"""
        [
          {"id":"plan","sessionId":"s","payload":{"type":"tool_call_started","callId":"a","name":"update_plan","input":{"plan":[{"step":"Read","status":"inProgress"}]}}},
          {"id":"done","sessionId":"s","payload":{"type":"task_list_updated","todos":[{"content":"Read","status":"completed"}]}},
          {"id":"end","sessionId":"s","payload":{"type":"turn_completed","status":"success"}}
        ]
        """#.utf8)
        let events = try JSONDecoder().decode([AgentEvent].self, from: data)
        let turn = try XCTUnwrap(buildTurns(events, busy: false).turns.first)
        XCTAssertEqual(turn.work.count, 1)
        guard case .checklist(let id, let tasks) = turn.segments.first?.prompt else { return XCTFail("missing checklist") }
        XCTAssertEqual(id, "plan")
        XCTAssertEqual(tasks.first?.status, "completed")
    }

    func testRepeatedStepInLaterPlanKeepsTheCompletedCard() throws {
        let data = Data(#"""
        [
          {"id":"first","sessionId":"s","payload":{"type":"task_list_updated","todos":[{"content":"Test","status":"completed"}]}},
          {"id":"end","sessionId":"s","payload":{"type":"turn_completed","status":"success"}},
          {"id":"prompt","sessionId":"s","payload":{"type":"user_message","text":"Again"}},
          {"id":"second","sessionId":"s","payload":{"type":"task_list_updated","todos":[{"content":"Test","status":"pending"}]}}
        ]
        """#.utf8)
        let events = try JSONDecoder().decode([AgentEvent].self, from: data)
        let history = buildTurns(events, busy: true)
        let ids = history.turns.flatMap(\.work).compactMap { item -> String? in
            if case .checklist(let id, _) = item { return id }
            return nil
        }
        XCTAssertEqual(ids, ["first", "second"])
        XCTAssertFalse(history.needsEarlierTasks)
    }

    func testIncrementalUpdateLoadsItsTaskAndRepeatedCreateGetsANewCard() throws {
        let data = Data(#"""
        [
          {"id":"first","sessionId":"s","payload":{"type":"task_list_updated","todos":[{"content":"Test","status":"pending","id":"1"}]}},
          {"id":"update","sessionId":"s","payload":{"type":"tool_call_started","callId":"a","name":"TaskUpdate","input":{"taskId":"1","status":"completed"}}},
          {"id":"second","sessionId":"s","payload":{"type":"tool_call_started","callId":"b","name":"TaskCreate","input":{"subject":"Test"}}}
        ]
        """#.utf8)
        let events = try JSONDecoder().decode([AgentEvent].self, from: data)
        XCTAssertTrue(buildTurns(Array(events.dropFirst()), busy: true).needsEarlierTasks)
        let history = buildTurns(events, busy: true)
        XCTAssertFalse(history.needsEarlierTasks)
        let cards = history.turns.flatMap(\.work).compactMap { item -> String? in
            if case .checklist(let id, let todos) = item { return id + "-" + todos[0].status }
            return nil
        }
        XCTAssertEqual(cards, ["first-completed", "second-pending"])
    }

    func testToolInputUpdatesKeepOneTranscriptRow() throws {
        let data = Data(#"[{"id":"start","sessionId":"s","payload":{"type":"tool_call_started","callId":"call","name":"read_file","toolType":"file_read","input":{}}},{"id":"update","sessionId":"s","payload":{"type":"tool_call_updated","callId":"call","input":{"path":"/repo/main.swift"}}}]"#.utf8)
        let events = try JSONDecoder().decode([AgentEvent].self, from: data)
        let turns = buildTurns(events, busy: true).turns
        XCTAssertEqual(turns.count, 1)
        XCTAssertEqual(turns[0].work.count, 1)
        guard case .tool(let call) = turns[0].work[0] else { return XCTFail("missing tool") }
        XCTAssertEqual(call.id, "start")
        XCTAssertEqual(call.input["path"]?.string, "/repo/main.swift")
    }
}
