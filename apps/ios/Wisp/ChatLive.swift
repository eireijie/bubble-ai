import SwiftUI

/** An agent's reply as it streams in over the websocket, before it's posted as a message. */
struct LiveRun: Identifiable, Equatable {
  var id: String
  var agentId: String
  var channelId: String
  var threadId: String?
  var text = ""
  /** the last tool it called, and the file that tool works on, for "Reading main.ts" */
  var tool: String?
  var file: String?
  /** how many tools it has called, so a run that sits on one thing can be told from one that goes on (the bubble's look) */
  var calls = 0

  /**
   * Add what a run event says. Only the agent's own words go into the reply text; a tool call
   * moves the working line, and tool output, statuses and errors never land in the bubble.
   */
  mutating func apply(type: String, text new: String?, tool newTool: String? = nil, file newFile: String? = nil) {
    if type == "tool_call", let newTool { tool = newTool; file = newFile; calls += 1 }
    if type == "text", let new { text += new }
  }

  /** What each working agent's bubble shows (its oldest run's tool, or writing), without any words (Store.liveLooks). */
  static func looks(_ runs: [String: LiveRun]) -> [String: BubbleState] {
    Dictionary(grouping: runs.values, by: \.agentId).mapValues { runs in
      BubbleWork.state(tool: runs.min { $0.id < $1.id }?.tool, writing: runs.contains { !$0.text.isEmpty })
    }
  }
}

/** Where a run is writing, without its words (Store.liveSlots). */
struct LiveSlot: Equatable {
  var id: String
  var channelId: String
  var threadId: String?

  /** oldest run first, the order the chat shows them in */
  static func of(_ runs: [String: LiveRun]) -> [LiveSlot] {
    runs.values.map { LiveSlot(id: $0.id, channelId: $0.channelId, threadId: $0.threadId) }.sorted { $0.id < $1.id }
  }
}

extension Store {
  func applyLive(runId: String, agentId: String, channelId: String, threadId: String?, type: String, text: String?, tool: String? = nil, file: String? = nil) {
    var run = liveRuns[runId] ?? LiveRun(id: runId, agentId: agentId, channelId: channelId, threadId: threadId)
    run.apply(type: type, text: text, tool: tool, file: file)
    if liveRuns[runId] != run { liveRuns[runId] = run }
  }

  /** The agent's reply was posted (or it stopped): its preview goes away. */
  func clearLive(agent agentId: String, channel channelId: String? = nil) {
    guard liveRuns.values.contains(where: { $0.agentId == agentId && (channelId == nil || $0.channelId == channelId) }) else { return }
    liveRuns = liveRuns.filter { !($0.value.agentId == agentId && (channelId == nil || $0.value.channelId == channelId)) }
  }

  /** What's being written right now in this channel (or thread), oldest first. */
  func streaming(in channelId: String, thread: String?) -> [LiveRun] {
    liveRuns.values
      .filter { $0.channelId == channelId && $0.threadId == thread }
      .sorted { $0.id < $1.id }
  }

  /** The runs writing in this channel (or thread), oldest first, by id. Reads liveSlots, so it changes only when a run starts or ends. */
  func streamingIds(in channelId: String, thread: String?) -> [String] {
    liveSlots.filter { $0.channelId == channelId && $0.threadId == thread }.map(\.id)
  }

  var liveLength: Int { liveRuns.values.reduce(0) { $0 + $1.text.count } }

  /** How much has streamed into this channel (or thread) so far: what a chat follows while it's written. */
  func liveLength(in channelId: String, thread: String?) -> Int {
    liveRuns.values.reduce(0) { $1.channelId == channelId && $1.threadId == thread ? $0 + $1.text.utf8.count : $0 }
  }
}

