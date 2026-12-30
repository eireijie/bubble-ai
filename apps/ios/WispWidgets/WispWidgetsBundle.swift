import SwiftUI
import WidgetKit

@main
struct WispWidgetsBundle: WidgetBundle {
  var body: some Widget {
    AgentWidget()
    MadeForYouWidget()
    NeedsYouWidget()
    AgentsWidget()
    LockWidget()
    AgentJobActivity()
  }
}
