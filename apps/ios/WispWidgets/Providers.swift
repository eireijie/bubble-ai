import SwiftUI
import WidgetKit

/** One moment of any of the widgets, with whatever its owner picked. */
struct BubbleEntry: TimelineEntry {
  var data: WidgetData
  var chosen: String? = nil
  var date: Date { data.moment.date }

  static func current(_ chosen: String? = nil, preview: Bool) -> BubbleEntry {
    let store = WidgetStore()
    let cache = store.load()
    let signedIn = WidgetKeychain().load() != nil
    // the gallery shows an example until there's something of their own to show
    if preview && (cache?.snapshot == nil || !signedIn) { return BubbleEntry(data: .sample) }
    let moment = WidgetPlanner.plan(signedIn: signedIn, cache: cache).moments[0]
    return BubbleEntry(data: WidgetData(moment: moment, snapshot: cache?.snapshot, asOf: cache?.fetchedAt, store: store), chosen: chosen)
  }

  static func timeline(_ chosen: String? = nil) async -> Timeline<BubbleEntry> {
    let store = WidgetStore()
    let plan = await WidgetTimelines.plan(store: store)
    let cache = store.load()
    let ticking = cache?.snapshot.map { $0.counts.working > 0 || $0.counts.waiting > 0 } ?? false
    let entries = WidgetTimelines.moments(plan, ticking: ticking).map {
      BubbleEntry(data: WidgetData(moment: $0, snapshot: cache?.snapshot, asOf: cache?.fetchedAt, store: store), chosen: chosen)
    }
    return Timeline(entries: entries, policy: plan.reloadAt.map { .after($0) } ?? .never)
  }
}

struct BubbleProvider: TimelineProvider {
  func placeholder(in context: Context) -> BubbleEntry { BubbleEntry(data: .sample) }
  func getSnapshot(in context: Context, completion: @escaping @Sendable (BubbleEntry) -> Void) { completion(.current(preview: context.isPreview)) }
  func getTimeline(in context: Context, completion: @escaping @Sendable (Timeline<BubbleEntry>) -> Void) {
    Task { completion(await BubbleEntry.timeline()) }
  }
}

struct AgentProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> BubbleEntry { BubbleEntry(data: .sample) }
  func snapshot(for configuration: PickAgentIntent, in context: Context) async -> BubbleEntry { .current(configuration.agent?.id, preview: context.isPreview) }
  func timeline(for configuration: PickAgentIntent, in context: Context) async -> Timeline<BubbleEntry> { await BubbleEntry.timeline(configuration.agent?.id) }
}

struct MadeForYouProvider: AppIntentTimelineProvider {
  func placeholder(in context: Context) -> BubbleEntry { BubbleEntry(data: .sample) }
  func snapshot(for configuration: PickCustomWidgetIntent, in context: Context) async -> BubbleEntry { .current(configuration.widget?.id, preview: context.isPreview) }
  func timeline(for configuration: PickCustomWidgetIntent, in context: Context) async -> Timeline<BubbleEntry> { await BubbleEntry.timeline(configuration.widget?.id) }
}
