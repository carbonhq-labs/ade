import Foundation

/// Any JSON value. Tool inputs are free-form, and call arguments go out as these.
enum JSON: Codable, Hashable {
    case null, bool(Bool), number(Double), string(String), array([JSON]), object([String: JSON])

    init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if c.decodeNil() { self = .null }
        else if let b = try? c.decode(Bool.self) { self = .bool(b) }
        else if let n = try? c.decode(Double.self) { self = .number(n) }
        else if let s = try? c.decode(String.self) { self = .string(s) }
        else if let a = try? c.decode([JSON].self) { self = .array(a) }
        else { self = .object(try c.decode([String: JSON].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        switch self {
        case .null: try c.encodeNil()
        case .bool(let b): try c.encode(b)
        // Whole numbers go out as integers: serde refuses `1.0` for a `u32`.
        case .number(let n) where n == n.rounded() && abs(n) < 1e15: try c.encode(Int(n))
        case .number(let n): try c.encode(n)
        case .string(let s): try c.encode(s)
        case .array(let a): try c.encode(a)
        case .object(let o): try c.encode(o)
        }
    }

    subscript(key: String) -> JSON? {
        if case .object(let o) = self { return o[key] }
        return nil
    }

    var string: String? {
        if case .string(let s) = self { return s }
        return nil
    }

    /// For an error reply, which is usually a sentence and occasionally an object.
    var message: String {
        if case .string(let s) = self { return s }
        let data = (try? JSONEncoder().encode(self)) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }
}

extension JSON: ExpressibleByStringLiteral, ExpressibleByBooleanLiteral, ExpressibleByIntegerLiteral,
    ExpressibleByNilLiteral, ExpressibleByArrayLiteral {
    init(stringLiteral value: String) { self = .string(value) }
    init(booleanLiteral value: Bool) { self = .bool(value) }
    init(integerLiteral value: Int) { self = .number(Double(value)) }
    init(nilLiteral: ()) { self = .null }
    init(arrayLiteral elements: JSON...) { self = .array(elements) }
    init(_ s: String?) { self = s.map(JSON.string) ?? .null }
    init(_ n: Int?) { self = n.map { .number(Double($0)) } ?? .null }
}

struct CarbonError: LocalizedError {
    let message: String
    init(_ message: String) { self.message = message }
    var errorDescription: String? { message }
}

/// A key for decoding by name, so a payload reads `c.decode(String.self, forKey: "text")`.
struct Key: CodingKey, ExpressibleByStringLiteral {
    let stringValue: String
    init(stringValue: String) { self.stringValue = stringValue }
    init(stringLiteral value: String) { stringValue = value }
    var intValue: Int? { nil }
    init?(intValue: Int) { nil }
}

// MARK: Frames

struct Call: Encodable {
    let id: Int
    let cmd: String
    let args: [String: JSON]
}

/// What every incoming frame is read as first, to route it.
struct Head: Decodable {
    let id: Int?
    let event: String?
    let err: JSON?
}

/// `{"id":n,"ok":…}` or `{"id":n,"err":…}`. A rejected call throws its own sentence.
struct Reply<T: Decodable>: Decodable {
    let ok: T

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        if let err = try c.decodeIfPresent(JSON.self, forKey: "err") { throw CarbonError(err.message) }
        ok = try c.decode(T.self, forKey: "ok")
    }
}

struct EventFrame<T: Decodable>: Decodable {
    let payload: T
}

// MARK: Sessions

/// One index entry. Fields the phone does not read are left undecoded, so a
/// newer server adding some costs nothing.
func parseDate(_ s: String) -> Date? {
    let f = ISO8601DateFormatter()
    f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    if let d = f.date(from: s) { return d }
    f.formatOptions = [.withInternetDateTime]
    return f.date(from: s)
}

/// The server's first frame, for the one field the phone reads off it.
struct Welcome: Decodable {
    let dictation: Bool?
}

struct AgentOption: Decodable, Hashable, Identifiable {
    struct Choice: Decodable, Hashable {
        let value: String
        let name: String?
        let description: String?

        var label: String { name?.isEmpty == false ? name! : value }
    }

    let id: String
    let name: String
    let description: String?
    let category: String?
    let currentValue: String?
    let pendingValue: String?
    let rejection: String?
    let options: [Choice]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        id = try c.decode(String.self, forKey: "id")
        let label = try? c.decode(String.self, forKey: "name")
        name = label?.isEmpty == false ? label! : id
        description = try? c.decode(String.self, forKey: "description")
        category = try? c.decode(String.self, forKey: "category")
        currentValue = try? c.decode(String.self, forKey: "currentValue")
        pendingValue = try? c.decode(String.self, forKey: "pendingValue")
        rejection = try? c.decode(String.self, forKey: "rejection")
        options = (try? c.decode([Choice].self, forKey: "options")) ?? []
    }

    func value(_ picked: String?) -> String? {
        if let picked, options.contains(where: { $0.value == picked }) { return picked }
        return currentValue
    }

    var isComposerOption: Bool { ["model", "mode", "thought_level"].contains(category ?? "") }

    func preferenceKey(harness: String, server: UUID?) -> String {
        "\(Picks.preferenceKey(harness, server: server))|\(id)"
    }
}

struct RecoveryChanged: Decodable { let sessionId: String }

struct SessionItem: Decodable, Hashable {
    let sessionId: String
    let harness: String
    let cwd: String
    let projectPath: String
    var title: String
    let model: String
    let effort: String?
    let permissionMode: String
    let fast: Bool?
    var status: String
    var modified: String
    let archived: Bool?
    let branch: String?
    let worktreeName: String?
    let worktreeRemoved: Bool?
    let hidden: Bool?
    /// Set aside by the reader: started, not wanted now.
    let aside: Bool?
    let parentSessionId: String?

    var busy: Bool { status == "in_progress" }
    var project: String { (projectPath as NSString).lastPathComponent }
}

/// One branch's pull request, as `pr_marks` answers it. Only `OPEN` and
/// `MERGED` are asked for; `checksState` is `RUNNING`, `FAILING` or `CLEAR`.
struct PrMark: Decodable, Hashable {
    let number: Int
    let headRefName: String
    let isDraft: Bool
    let state: String
    let checksState: String
}

struct Snapshot: Decodable {
    let events: [AgentEvent]
    let olderBefore: Int?
    var tailBaseline: TailBaseline? = nil
}

struct TailBaseline: Decodable {
    let promptId: String
    let baseline: String?
}

struct SessionRecovery: Decodable {
    let events: [AgentEvent]
    let olderBefore: Int?
    let reset: Bool
    var tailBaseline: TailBaseline? = nil
}

struct LiveState: Decodable {
    let asks: [AgentEvent]
    let tasks: [AgentEvent]
    /// Every non-empty queue; absent from a server that predates `queue_changed`.
    let queued: [QueueChanged]?
    let secrets: [SecretHandoff]?
}

struct SecretHandoff: Decodable, Identifiable {
    struct Field: Decodable { let name: String; let label: String }
    struct Selector: Decodable { let name: String; let selector: String }
    struct Target: Decodable {
        let kind: String
        let command: [String]?
        let path: String?
        let origin: String?
        let fields: [Selector]?
        let submit: String?
    }
    let id: String
    let sessionId: String
    let agent: String
    let purpose: String
    let fields: [Field]
    let target: Target
    let cwd: String
    let expiresAt: Double
    let state: String
    let message: String?
    let keepFile: Bool
    let keepBlocked: String?
    let submitLabel: String?
}

struct SecretRequestsChanged: Decodable {
    let sessionId: String
    let requests: [SecretHandoff]
}

/// A session's whole queue, sent each time it moves.
struct QueueChanged: Decodable {
    let sessionId: String
    let queued: [Queued]
}

struct StatusEvent: Decodable {
    let sessionId: String
    let status: String
    let modified: String?
}

struct TitleEvent: Decodable {
    let sessionId: String
    let title: String
}

struct SendOutcome: Decodable {
    /// The new index entry, flattened into a snapshot; only on the send that created it.
    let snapshot: SessionItem?
    let queued: Queued?
}

struct Queued: Decodable, Hashable {
    let id: String
    let text: String
    let attachmentPaths: [String]
    let mcpServers: [String]

    enum CodingKeys: String, CodingKey { case id, text, attachmentPaths, mcpServers }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = try c.decode(String.self, forKey: .id)
        text = try c.decode(String.self, forKey: .text)
        attachmentPaths = (try? c.decode([String].self, forKey: .attachmentPaths)) ?? []
        mcpServers = (try? c.decode([String].self, forKey: .mcpServers)) ?? []
    }
}

// MARK: Events

struct AgentEvent: Decodable, Identifiable {
    let id: String
    let sessionId: String
    /// Set on a subagent's own events, which the chat does not draw.
    let subagent: JSON?
    let payload: Payload
}

struct PermissionOption: Decodable, Hashable {
    let id: String
    let label: String
    let behavior: String
    /// `once`, `always_rule`, `always_directory`, `switch_mode` or `deny`; absent from an older server.
    let kind: String?
}

struct PermissionRequest: Decodable, Hashable {
    let requestId: String
    let toolName: String
    let displayName: String?
    let title: String?
    let description: String?
    let input: JSON?
    let options: [PermissionOption]
}

struct QuestionOption: Decodable, Hashable {
    let label: String
    let description: String?
}

struct Question: Decodable, Hashable {
    let question: String
    let header: String?
    let multiSelect: Bool
    let options: [QuestionOption]
    /// False on pi's select and confirm, which take an offered option or nothing.
    let freeText: Bool?
}

struct QuestionsRequest: Decodable, Hashable {
    let replyAsMessage: Bool?
    let requestId: String
    let questions: [Question]
}

/// A picture on a prompt or a tool result. `path` is the archived copy under
/// `~/.carbon/attachments`, read through the server's `/file`.
struct ImageRef: Decodable, Hashable {
    let path: String?
    let url: String?
    let mimeType: String?
}

/// One entry that may fail alone, so a bad image costs that image.
private struct LenientImage: Decodable {
    let ref: ImageRef?
    init(from decoder: Decoder) { ref = try? ImageRef(from: decoder) }
}

/// A list of images that never fails its event: absent or malformed reads as none.
func decodeImages(_ c: KeyedDecodingContainer<Key>) -> [ImageRef] {
    ((try? c.decode([LenientImage].self, forKey: "images")) ?? []).compactMap(\.ref)
}

struct ChecklistItem: Decodable {
    var content: String
    var status: String
    var id: String?
}

struct ToolResult: Decodable {
    let structured: JSON?
    let text: String
    let isError: Bool
    let images: [ImageRef]

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        structured = try? c.decode(JSON.self, forKey: "structured")
        text = try c.decode(String.self, forKey: "text")
        isError = try c.decodeIfPresent(Bool.self, forKey: "isError") ?? false
        images = decodeImages(c)
    }
}

enum Payload: Decodable {
    case turnReplayed(promptEventId: String, replacementEventId: String)
    case turnCompleted(failed: Bool, finalText: String?)
    /// `queued` is a prompt typed into a running turn, which answers it inside that turn.
    case userMessage(text: String, fromTitle: String?, fromId: String?, queued: Bool, images: [ImageRef], mcpServers: [String])
    case checklist([ChecklistItem])
    case assistantText(String)
    case toolStarted(callId: String, name: String, toolType: String, input: JSON, title: String?)
    case toolUpdated(callId: String, input: JSON)
    case toolCompleted(callId: String, result: ToolResult)
    case permissionRequested(PermissionRequest)
    case questionsAsked(QuestionsRequest)
    case permissionDecided(requestId: String)
    case backgroundTasks(count: Int)
    case error(String)
    case other(String)

    /// A payload whose shape moved decodes as `.other` rather than failing the
    /// event, and with it the whole list it arrived in.
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Key.self)
        let type = (try? c.decode(String.self, forKey: "type")) ?? "unknown"
        do {
            switch type {
            case "turn_replayed":
                self = .turnReplayed(promptEventId: try c.decode(String.self, forKey: "promptEventId"),
                                     replacementEventId: try c.decode(String.self, forKey: "replacementEventId"))
            case "turn_completed":
                // A user's Stop ends a turn as `error` too; the desktop's `drawsFailure` rule.
                let stop = try c.decodeIfPresent(String.self, forKey: "stopReason") ?? ""
                self = .turnCompleted(
                    failed: try c.decode(String.self, forKey: "status") == "error" && !stop.hasPrefix("aborted"),
                    finalText: try c.decodeIfPresent(String.self, forKey: "finalText"))
            case "user_message":
                let from = try c.decodeIfPresent([String: String].self, forKey: "from")
                self = .userMessage(
                    text: try c.decode(String.self, forKey: "text"),
                    fromTitle: from?["title"], fromId: from?["sessionId"],
                    queued: (try? c.decode(Bool.self, forKey: "queued")) ?? false,
                    images: decodeImages(c),
                    mcpServers: (try? c.decode([String].self, forKey: "mcpServers")) ?? [])
            case "task_list_updated":
                self = .checklist(try c.decode([ChecklistItem].self, forKey: "todos"))
            case "assistant_text":
                self = .assistantText(try c.decode(String.self, forKey: "text"))
            case "tool_call_started":
                self = .toolStarted(
                    callId: try c.decode(String.self, forKey: "callId"),
                    name: try c.decode(String.self, forKey: "name"),
                    toolType: (try? c.decode(String.self, forKey: "toolType")) ?? "other",
                    input: (try? c.decode(JSON.self, forKey: "input")) ?? .null,
                    title: try c.decodeIfPresent(String.self, forKey: "title"))
            case "tool_call_completed":
                self = .toolCompleted(
                    callId: try c.decode(String.self, forKey: "callId"),
                    result: try c.decode(ToolResult.self, forKey: "result"))
            case "tool_call_updated":
                self = .toolUpdated(
                    callId: try c.decode(String.self, forKey: "callId"),
                    input: try c.decode(JSON.self, forKey: "input"))
            case "permission_requested":
                self = .permissionRequested(try PermissionRequest(from: decoder))
            case "questions_asked":
                self = .questionsAsked(try QuestionsRequest(from: decoder))
            case "permission_decided":
                self = .permissionDecided(requestId: try c.decode(String.self, forKey: "requestId"))
            case "background_tasks_changed":
                self = .backgroundTasks(count: try c.decode([JSON].self, forKey: "tasks").count)
            case "error":
                self = .error(try c.decode(String.self, forKey: "message"))
            default:
                self = .other(type)
            }
        } catch {
            self = .other(type)
        }
    }

    /// Superseded or running counters the server never logs either.
    var isTransient: Bool {
        if case .other(let t) = self { return ["delta", "usage_update", "model_request_started", "repo_changed"].contains(t) }
        return false
    }

    var askId: String? {
        switch self {
        case .permissionRequested(let r): r.requestId
        case .questionsAsked(let r): r.requestId
        default: nil
        }
    }
}
