import Foundation

/** What a bubble is doing, named for how it looks (web: bubbleWork.ts). */
enum BubbleState: String, CaseIterable {
  case idle, thinking, searching, reading, working, streaming, waiting, writing, sending, finished, failed, drowsy, listening, sleeping, waking, curious, confused, annoyed
}

/*
 * Which look a bubble shows for what its agent is doing (2026-12-20). The reference app picks a look from the
 * activity (searching: rings going out, waiting: dots circling, ...); this is that table for our own kinds of work.
 * The same table as the web's bubbleWork.ts, and the web's agentActivity.ts kinds of work.
 */
enum BubbleWork {
  /** A kind of work, from the tool an agent calls (web: agentActivity.ts WorkKind). */
  enum Kind: String, CaseIterable {
    case memoryRead = "memory-read", memoryWrite = "memory-write", computer, help, edit, read, find, command
    case webSearch = "web-search", browse, approval, routine, tasks, plan, post, delegate, discuss, other
  }

  /** "mcp__wisp__memory_search" -> "memory_search"; "WebFetch" -> "webfetch" (web: toolKey) */
  static func toolKey(_ name: String) -> String {
    var n = name
    for pattern in ["^mcp__(?:wisp|warren)__", "^mcp__[^_]+__", "^mcp__", "^(?:wisp|warren)\\."] {
      if let r = n.range(of: pattern, options: .regularExpression) { n.removeSubrange(r) }
    }
    return n.lowercased()
  }

  private static func matches(_ s: String, _ pattern: String) -> Bool { s.range(of: pattern, options: .regularExpression) != nil }
  private static let plans: Set<String> = ["todowrite", "todo_write", "todo", "update_plan", "plan", "think"]
  private static let edits: Set<String> = ["edit", "multiedit", "write", "apply_patch", "str_replace", "str_replace_editor", "notebookedit", "file_write", "file_edit", "create_file", "write_file", "edit_file", "replace"]
  private static let reads: Set<String> = ["read", "file_view", "view", "cat", "read_file", "notebookread", "open_file", "view_image"]
  private static let finds: Set<String> = ["glob", "grep", "ls", "list_dir", "list_directory", "find", "search_files", "codebase_search", "file_search"]
  private static let commands: Set<String> = ["bash", "shell", "exec", "exec_command", "run", "run_command", "terminal", "command", "local_shell", "powershell", "killshell", "bashoutput"]

  /** Which kind of work a tool call is (web: workKind). */
  static func kind(_ name: String) -> Kind {
    let t = toolKey(name)
    if t == "computer_ask_human" { return .help }
    if t.hasPrefix("computer_") || t == "computer" { return .computer }
    if t == "memory_remember" || t == "memory_write" || t == "memory_append" { return .memoryWrite }
    if t.hasPrefix("memory_") || t.hasPrefix("vault_") { return .memoryRead }
    if t == "approval_request" { return .approval }
    if t == "routine_save" || t.hasPrefix("routine_") { return .routine }
    if t == "task_delegate" || t == "team_run" { return .delegate }
    if t.hasPrefix("task_") { return .tasks }
    if t == "chat_send" { return .post }
    if t == "discussion_start" || t.hasPrefix("discussion_") { return .discuss }
    if plans.contains(t) { return .plan }
    if edits.contains(t) { return .edit }
    if reads.contains(t) { return .read }
    if finds.contains(t) { return .find }
    if commands.contains(t) { return .command }
    if matches(t, "(web_?search|search_web|google)") { return .webSearch }
    if matches(t, "(web_?fetch|fetch|browse|browser|navigate|url|web)") { return .browse }
    return .other
  }

  /** the quiet idle turns ("B", "D") a look sits on, against the authored clips (BubbleClips) */
  static let idleClips: Set<String> = ["B", "D"]

  struct Look: Equatable {
    /** the clips it plays, in turn (the busy ones in a shuffled order); "B" and "D" are the idle turns */
    var clips: [String]
    /** the look the body morphs into */
    var morph: BubbleLooks.Morph? = nil
    /** a face it holds the whole time (without it the clips' own faces play) */
    var face: BubbleExpr.Face? = nil
    /** the state it goes to when its clips are over, or after `hold` seconds */
    var next: BubbleState? = nil
    var hold: Double? = nil
  }

  /** how long a bubble waits on the same thing before it dozes off (s) */
  static let stuckAfter = 120.0
  /** how long the surprise of waking up lasts (s) */
  static let wakingFor = 1.6

  static let busy = ["busyA", "busyB", "busyC", "busyD", "busyE", "busyF"]

  /** every state and what it plays */
  static let states: [BubbleState: Look] = [
    .idle: Look(clips: []),
    .thinking: Look(clips: ["B"], morph: .thinking),
    .searching: Look(clips: ["B"], morph: .searching),
    .reading: Look(clips: busy),
    .working: Look(clips: busy),
    .streaming: Look(clips: ["writeA", "writeB", "writeC"]),
    .waiting: Look(clips: ["B"], morph: .waiting),
    .writing: Look(clips: ["B"], morph: .writing),
    .sending: Look(clips: ["B"], morph: .sending),
    .finished: Look(clips: ["doneB", "doneA"], face: .happy, next: .idle),
    .failed: Look(clips: ["stopB"], next: .idle),
    .drowsy: Look(clips: ["stopC"]),
    .listening: Look(clips: ["D"], face: .calm),
    .sleeping: Look(clips: ["B"], face: .sleepy),
    .waking: Look(clips: ["B"], face: .surprised, next: .idle, hold: wakingFor),
    .curious: Look(clips: ["busyB"], face: .inspecting),
    .confused: Look(clips: ["stopA"]),
    .annoyed: Look(clips: ["stopA"], face: .squinted),
  ]
  static func look(_ s: BubbleState) -> Look { states[s]! }

  /** a tool that checks on a command it left running: the agent is waiting on it */
  private static let waitsOnCommand: Set<String> = ["bashoutput", "killshell", "await", "wait", "wait_for", "check_command", "command_status"]

  /** the look for a kind of work (`command` is a short command unless it is waiting on one that is still going) */
  static let kindState: [Kind: BubbleState] = [
    .plan: .thinking,
    .tasks: .working,
    .find: .searching,
    .webSearch: .searching,
    .memoryRead: .searching,
    .approval: .waiting,
    .help: .waiting,
    .command: .working,
    .edit: .writing,
    .memoryWrite: .writing,
    .routine: .writing,
    .post: .sending,
    .delegate: .sending,
    .discuss: .sending,
    .read: .reading,
    .browse: .reading,
    .computer: .working,
    .other: .working,
  ]

  /** What a bubble shows while its agent uses `tool` (nil: nothing yet, so it is thinking), or writes its reply. */
  static func state(tool: String?, writing: Bool = false) -> BubbleState {
    if writing { return .streaming }
    guard let tool, !tool.isEmpty else { return .thinking }
    if waitsOnCommand.contains(toolKey(tool)) { return .waiting }
    return kindState[kind(tool)]!
  }

  /** the face each state holds or ends on, for what it says about the agent (the table above, as the face triggers) */
  static let faceFor: [BubbleState: BubbleExpr.Face] = [
    .finished: .happy, .failed: .sad, .drowsy: .sleepy, .listening: .calm, .sleeping: .sleepy,
    .waking: .surprised, .curious: .inspecting, .confused: .confused, .annoyed: .squinted,
  ]

  /** the face a mood holds when it is not working: listening is calm, asleep sleepy, an agent that cannot go on confused */
  static func face(for mood: GhostMood) -> BubbleExpr.Face? {
    switch mood {
    case .listening: .calm
    case .asleep: .sleepy
    case .error: .confused
    default: nil
    }
  }

  /*
   * While an agent works its bubble never sits still on one look (2026-12-20, owner: "it should cycle through the looks").
   * The reference app cycles where it has several clips: busy work plays its six body moves one after another in a shuffled
   * order (4 to 8 s each), and writing the reply plays its three (2.4 to 2.6 s each). The dot, rings, circling dots, pencil
   * and shot dot it holds for as long as the work lasts; here, none holds longer than `cycleHold` s: after that it morphs into
   * the next look of `cycle`. A busy or writing-the-reply primary stays in its own family and just keeps changing clips (none
   * longer than `clipCap` s); the other kinds lead with their look and go round all of `cycle`, never the same look twice in a
   * row, and the busy and writing-the-reply looks in that round play one clip each. Reading and the other busy moves are one
   * look ("working"). (web: CYCLE)
   */
  static let cycle: [BubbleState] = [.thinking, .searching, .working, .waiting, .writing, .sending, .streaming]
  static let cycleHold = 5.0
  /** no clip plays longer than this (the longest busy clip is 8 s) */
  static let clipCap = 5.0
  /** the looks that are several clips of body moves rather than one morph */
  static let families: [BubbleState] = [.working, .streaming]

  #if DEBUG
  /**
   * Debug builds only, for recording the looks: launched with BUBBLE_DEBUG_WORK=<state> (thinking, searching, reading,
   * working, waiting, writing, sending, streaming), every busy agent's bubble works as that state, whatever its tool.
   */
  static let debugWork: BubbleState? = ProcessInfo.processInfo.environment["BUBBLE_DEBUG_WORK"].flatMap { BubbleState(rawValue: $0) }
  #endif
  /** the states that cycle (everything the agent does while it works; done, failed, drowsy and the faces do not) */
  static func isWorking(_ s: BubbleState) -> Bool { s == .reading || cycle.contains(s) }
  /** the look a working state is shown as */
  static func lookOf(_ s: BubbleState) -> BubbleState { s == .reading ? .working : s }
  static func isFamily(_ s: BubbleState) -> Bool { families.contains(lookOf(s)) }
  /** the look after this one */
  static func nextLook(_ s: BubbleState) -> BubbleState {
    let i = cycle.firstIndex(of: lookOf(s)) ?? -1
    return cycle[(i + 1) % cycle.count]
  }
}
