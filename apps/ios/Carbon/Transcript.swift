import Foundation

struct Transcript {
    var events: [AgentEvent] = []
    var ids: Set<String> = []
    var olderBefore: Int?

    mutating func append(_ e: AgentEvent) {
        guard !ids.contains(e.id) else { return }
        ids.insert(e.id)
        events.append(e)
    }

    /// A reset changes the cursor, making an older in-flight page unsafe to prepend.
    func prepending(_ page: Snapshot, before: Int) -> Transcript? {
        guard olderBefore == before else { return nil }
        var next = self
        let older = page.events.filter { !ids.contains($0.id) }
        next.events.insert(contentsOf: older, at: 0)
        next.ids.formUnion(older.map(\.id))
        next.olderBefore = page.olderBefore
        return next
    }

    /// Places the log read before newer live output, replacing a gap on reset.
    func recovering(_ recovery: SessionRecovery, held: Set<String>) -> Transcript {
        let read = Set(recovery.events.map(\.id))
        let lastHeld = events.lastIndex { held.contains($0.id) }
        let boundary = lastHeld.map { $0 + 1 } ?? 0
        var next = Transcript(olderBefore: recovery.reset ? recovery.olderBefore : olderBefore)
        if !recovery.reset {
            for e in events[..<boundary] where !read.contains(e.id) { next.append(e) }
        }
        for e in recovery.events { next.append(e) }
        for e in events[boundary...] where !read.contains(e.id) { next.append(e) }
        return next
    }
}

enum ToolState { case pending, done, failed }

struct ToolCall: Identifiable {
    let id: String
    let name: String
    let toolType: String
    let input: JSON
    let title: String?
    let output: String?
    let state: ToolState
    var images: [ImageRef] = []

    /// What the row names beside its verb — the desktop's `toolSummary`.
    var summary: String? { title ?? toolSummary(name, toolType, input) }
}

/// One drawn line of a turn's work.
enum Item: Identifiable {
    case text(id: String, text: String)
    case checklist(id: String, tasks: [ChecklistItem])
    case tool(ToolCall)
    /// Consecutive calls to one tool, behind one row.
    case group(id: String, name: String, calls: [ToolCall], targets: Int, target: String?)
    /// A prompt typed into the running turn: the reader's own words, kept on
    /// screen through a collapse.
    case prompt(id: String, text: String, from: String?, images: [ImageRef])
    case failure(id: String, text: String)

    var id: String {
        switch self {
        case .checklist(let id, _), .text(let id, _), .group(let id, _, _, _, _), .prompt(let id, _, _, _), .failure(let id, _): id
        case .tool(let call): call.id
        }
    }

    /// Moves whenever the row grows: a group keeps its first call's id but gains calls.
    var newestId: String {
        if case .group(_, _, let calls, _, _) = self, let last = calls.last { return last.id }
        return id
    }

    var isChecklist: Bool { if case .checklist = self { true } else { false } }

    var alwaysVisible: Bool {
        switch self {
        case .prompt, .checklist: true
        default: false
        }
    }
}

/// A user prompt to the `turn_completed` that closes it.
struct Turn: Identifiable {
    let id: String
    var prompt: (text: String, from: String?, images: [ImageRef])?
    var work: [Item] = []
    var completed = false
    /// The red row a failed turn closes on.
    var failure: String?
    /// The turn's last message, which a collapsed turn keeps on screen.
    var finalText: String?
    /// `finalText` was the last row of `work` and is dropped from it, so it
    /// draws in the same place whether the fold is open or not.
    var finalLifted = false

    var running: Bool { !completed }
    /// Rows a collapse would hide: queued prompts stay on screen.
    var rows: Int { work.filter { !$0.alwaysVisible }.count }
}

/// A stretch of a turn between queued prompts, each folding on its own so a
/// prompt stays where it was typed.
struct Segment {
    var items: [Item]
    var prompt: Item?
}

extension Turn {
    var segments: [Segment] {
        var out: [Segment] = []
        var items: [Item] = []
        for item in work {
            if item.alwaysVisible {
                out.append(Segment(items: items, prompt: item))
                items = []
            } else {
                items.append(item)
            }
        }
        out.append(Segment(items: items, prompt: nil))
        return out
    }
}

/// The pictures tools handed back in a folded stretch, drawn under its summary
/// line so a fold never hides them: the desktop's `segmentMedia`.
func foldedImages(_ items: [Item]) -> [ImageRef] {
    items.flatMap { item -> [ImageRef] in
        switch item {
        case .tool(let call): call.images
        case .group(_, _, let calls, _, _): calls.flatMap(\.images)
        default: []
        }
    }
}

/// "3 tool calls · 1 message", the desktop's summary line.
func summaryLabel(_ items: [Item]) -> String {
    var calls = 0, messages = 0
    for item in items {
        switch item {
        case .tool: calls += 1
        case .group(_, _, let c, _, _): calls += c.count
        case .text: messages += 1
        default: break
        }
    }
    var parts: [String] = []
    if calls > 0 { parts.append(plural(calls, "tool call")) }
    if messages > 0 { parts.append(plural(messages, "message")) }
    return parts.isEmpty ? plural(items.count, "step") : parts.joined(separator: " · ")
}

func plural(_ n: Int, _ word: String) -> String { "\(n) \(word)\(n == 1 ? "" : "s")" }

/// Keep each checklist anchored to its first write, including updates from later turns.
private func checklists(_ events: [AgentEvent], inputs: [String: JSON], results: [String: ToolResult])
    -> (cards: [String: [ChecklistItem]], consumed: Set<String>, needsEarlierTasks: Bool) {
    var cards: [String: [ChecklistItem]] = [:], consumed = Set<String>()
    var list: [ChecklistItem] = [], anchor: String?
    var turn = 0, lastWriteTurn = 0
    var needsEarlierTasks = false, hasSnapshot = false
    for event in events {
        var next: [ChecklistItem]
        var replacement = false, newPlan = false
        var deleted = false
        switch event.payload {
        case .userMessage(_, _, _, false, _, _):
            turn += 1
            continue
        case .checklist(let items):
            next = items
            replacement = true
        case .toolStarted(let call, let name, _, let original, _):
            let input = inputs[call] ?? original
            if results[call]?.isError == true { continue }
            switch name {
            case "TaskCreate":
                guard let subject = input["subject"]?.string, !subject.isEmpty else { continue }
                let result = results[call]
                let id = result?.structured?["task"]?["id"]?.string
                    ?? result?.text.firstMatch(of: #/Task #(\S+) created/#).map { String($0.1) }
                if result != nil && id == nil { continue }
                if !hasSnapshot { needsEarlierTasks = true }
                newPlan = list.allSatisfy { $0.status == "completed" }
                next = newPlan ? [] : list
                next.append(ChecklistItem(content: subject, status: "pending", id: id))
            case "TaskUpdate":
                guard let id = input["taskId"]?.string, !id.isEmpty else { continue }
                if !hasSnapshot { needsEarlierTasks = true }
                guard let i = list.firstIndex(where: { $0.id == id }) else { continue }
                next = list
                if input["status"]?.string == "deleted" { next.remove(at: i); deleted = true }
                else {
                    if let status = input["status"]?.string { next[i].status = status }
                    if let subject = input["subject"]?.string, !subject.isEmpty { next[i].content = subject }
                }
            case _ where ["TodoWrite", "todo_write", "update_plan"].contains(name)
                || name.wholeMatch(of: #/mcp__carbon_progress_*__update_checklist/#) != nil:
                guard case .array(let rows) = input["todos"] ?? input["plan"] else { continue }
                let merge = input["merge"] == .bool(true)
                if merge && !hasSnapshot { needsEarlierTasks = true }
                next = merge ? list : []
                for row in rows {
                    let id = row["id"]?.string, content = row["content"]?.string ?? row["step"]?.string
                    let raw = row["status"]?.string ?? "pending"
                    let status = raw == "inProgress" ? "in_progress" : raw
                    if merge, let id, let i = next.firstIndex(where: { $0.id == id }) {
                        if row["status"]?.string != nil { next[i].status = status }
                        if let content, !content.isEmpty { next[i].content = content }
                    } else if let content, !content.isEmpty {
                        next.append(ChecklistItem(content: content, status: status, id: id))
                    }
                }
                if !rows.isEmpty && next.isEmpty { continue }
                replacement = !merge
            default: continue
            }
        default: continue
        }
        if replacement {
            hasSnapshot = true
            let finished = list.allSatisfy { $0.status == "completed" }
            let laterTurn = lastWriteTurn != turn
            let disjoint = Set(list.map(\.content)).isDisjoint(with: next.map(\.content))
            newPlan = ((finished || laterTurn) && disjoint)
                || (finished && laterTurn && next.contains { $0.status != "completed" })
        }
        consumed.insert(event.id)
        if next.isEmpty {
            if let anchor, deleted || list.contains(where: { $0.status != "completed" }) { cards.removeValue(forKey: anchor) }
            anchor = nil
        } else {
            if anchor == nil || newPlan {
                anchor = event.id
            }
            if let anchor { cards[anchor] = next }
        }
        list = next
        lastWriteTurn = turn
    }
    return (cards, consumed, needsEarlierTasks)
}

/// The desktop's `buildTranscript`, cut down to what the phone draws:
/// subagents' own events are skipped, a call joins its result on `callId` and
/// is pending only while the session is busy, and runs of one tool group.
func buildTurns(_ events: [AgentEvent], busy: Bool, asks: [AgentEvent] = []) -> (turns: [Turn], needsEarlierTasks: Bool) {
    var removed = Set(asks.compactMap { event -> String? in
        guard case .questionsAsked(let ask) = event.payload, ask.replyAsMessage == true else { return nil }
        return ask.requestId
    })
    for event in events {
        if case .turnReplayed(let prompt, let replacement) = event.payload,
           let start = events.firstIndex(where: { $0.id == prompt }),
           let end = events.firstIndex(where: { $0.id == replacement }), start < end {
            removed.formUnion(events[start..<end].map(\.id))
        }
    }
    let main = events.filter { $0.subagent == nil && !removed.contains($0.id) }
    var results: [String: ToolResult] = [:]
    var inputs: [String: JSON] = [:]
    for e in main {
        if case .toolCompleted(let id, let r) = e.payload { results[id] = r }
        if case .toolStarted(let id, _, _, let input, _) = e.payload { inputs[id] = input }
        if case .toolUpdated(let id, let input) = e.payload { inputs[id] = input }
    }
    // A prompt abandons every call still open before it: no result is coming.
    var abandoned: Set<String> = []
    var open: [String] = []
    for e in main {
        switch e.payload {
        case .toolStarted(let callId, _, _, _, _) where results[callId] == nil: open.append(callId)
        case .userMessage(_, _, _, false, _, _): abandoned.formUnion(open); open = []
        default: break
        }
    }

    var turns: [Turn] = []
    var current: Turn?
    var calls: [ToolCall] = []

    func flushCalls() {
        guard !calls.isEmpty else { return }
        if calls.count >= 2 {
            let names = calls.map { $0.summary ?? "\u{0}\($0.id)" }
            let distinct = Set(names)
            let only = distinct.count == 1 ? calls[0].summary : nil
            current?.work.append(.group(id: "group-\(calls[0].id)", name: calls[0].name,
                                        calls: calls, targets: distinct.count, target: only))
        } else {
            current?.work.append(.tool(calls[0]))
        }
        calls = []
    }

    func close() {
        flushCalls()
        guard var turn = current else { return }
        current = nil
        // The harness says a failure twice; the red row wins.
        if let failure = turn.failure, case .text(_, let last)? = turn.work.last,
           last.trimmingCharacters(in: .whitespacesAndNewlines) == failure.trimmingCharacters(in: .whitespacesAndNewlines) {
            turn.work.removeLast()
        }
        if turn.completed, case .text(_, let last)? = turn.work.last {
            turn.finalText = last
            turn.finalLifted = true
            turn.work.removeLast()
        } else if turn.completed {
            // Cut short with a call after its last message: that message still ends the fold.
            for case .text(_, let text) in turn.work.reversed() { turn.finalText = text; break }
        }
        turns.append(turn)
    }

    let history = checklists(main, inputs: inputs, results: results)
    for e in main {
        if let tasks = history.cards[e.id] {
            if current == nil { current = Turn(id: "head-\(e.id)") }
            flushCalls()
            current?.work.append(.checklist(id: e.id, tasks: tasks))
            continue
        }
        if history.consumed.contains(e.id) { continue }
        switch e.payload {
        case .userMessage(let text, let fromTitle, let fromId, let queued, let images, _):
            let shown = stripSender(text, title: fromTitle, id: fromId)
            if queued, current != nil {
                flushCalls()
                current?.work.append(.prompt(id: e.id, text: shown, from: fromTitle, images: images))
            } else {
                close()
                current = Turn(id: e.id, prompt: (shown, fromTitle, images))
            }
        case .assistantText(let text) where !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty:
            if current == nil { current = Turn(id: "head-\(e.id)") }
            flushCalls()
            current?.work.append(.text(id: e.id, text: text))
        case .toolStarted(let callId, let name, let toolType, let input, let title):
            if current == nil { current = Turn(id: "head-\(e.id)") }
            let r = results[callId]
            let state: ToolState = r.map { $0.isError ? .failed : .done }
                ?? (busy && !abandoned.contains(callId) ? .pending : .done)
            let call = ToolCall(id: e.id, name: name, toolType: toolType, input: inputs[callId] ?? input,
                                title: title, output: r?.text, state: state, images: r?.images ?? [])
            // A delegated run keeps its own row, as the desktop's panel link does, and so
            // does a call carrying a picture: a closed group would hide it.
            let alone = toolType == "subagent_spawn" || !call.images.isEmpty
            if let last = calls.last, last.name != name || alone { flushCalls() }
            calls.append(call)
            if alone { flushCalls() }
        case .error(let message):
            if current == nil { current = Turn(id: "head-\(e.id)") }
            flushCalls()
            current?.work.append(.failure(id: e.id, text: message))
        case .turnCompleted(let failed, let finalText):
            if current == nil { current = Turn(id: "head-\(e.id)") }
            current?.completed = true
            if failed { current?.failure = finalText ?? "Turn failed" }
            close()
        default:
            break
        }
    }
    close()
    return (turns, history.needsEarlierTasks)
}

/// A relayed prompt opens with a line for the receiving agent; the bubble
/// names the sender instead. Rebuilt exactly as `relay.ts` does, never parsed.
func stripSender(_ text: String, title: String?, id: String?) -> String {
    guard let title, let id else { return text }
    let prefix = "[message from the Carbon session \"\(title)\" (\(id))]\n\n"
    return text.hasPrefix(prefix) ? String(text.dropFirst(prefix.count)) : text
}
