import SwiftUI

// The six Settings pages of your profile (2026-11-28 canvas "Where everything goes"), grouped the way
// the web groups them: You, Agents, Devices, Privacy, and About (UpdatesView).
// Each page is a short list of the pages it holds.

/** One row of a settings list: a line icon, the title, an optional value, a chevron. */
private struct SettingsLink<Destination: View>: View {
  var title: String
  var symbol: String
  var value: String? = nil
  var id: String
  @ViewBuilder var destination: () -> Destination

  var body: some View {
    NavigationLink { destination() } label: { RowLabel(title: title, value: value, leading: { rowIcon(symbol) }) }
      .accessibilityIdentifier(id)
  }
}

/** Settings › You: your profile, and how the app looks and behaves for you. */
struct PreferencesSettingsPage: View {
  @Environment(Store.self) private var store
  @AppStorage(ThemeSettings.themeKey, store: WispPreferences.standard) private var theme = "mono"

  var body: some View {
    SettingsPage("You", id: "settings-you") {
      CardGroup {
        SettingsLink(title: "Profile", symbol: "person.crop.circle", id: "settings-profile") { ProfileSettingsView() }
        SettingsLink(title: "Notifications", symbol: "bell", id: "settings-notifications") { NotificationSettingsView() }
        if store.role != "guest" {
          SettingsLink(title: "Widgets", symbol: "square.grid.2x2", id: "settings-widgets") { WidgetsSettingsView() }
        }
        SettingsLink(title: "Appearance", symbol: "circle.lefthalf.filled", value: AppTheme.named(theme).name, id: "settings-appearance") { AppearanceSettingsView() }
        SettingsLink(title: "App behavior", symbol: "switch.2", id: "settings-behavior") { PreferencesView() }
        if store.role != "guest" {
          SettingsLink(title: "Voice", symbol: "waveform", id: "settings-voice") { VoiceSettingsView() }
        }
      }
    }
  }
}

/** Settings › Agents: every rule for agents in one place. */
struct AgentsSettingsPage: View {
  @Environment(Store.self) private var store

  var body: some View {
    SettingsPage("Agents", id: "settings-agents-page") {
      if store.canManage {
        CardGroup {
          SettingsLink(title: "Permissions", symbol: "hand.raised", value: store.isOwner ? nil : "View only", id: "settings-agents") { AgentPolicyView() }
          SettingsLink(title: "Agent defaults", symbol: "slider.horizontal.3", id: "settings-agent-defaults") { AgentDefaultsView() }
          SettingsLink(title: "Outside agents", symbol: "arrow.down.left.circle", id: "settings-connections") { ConnectionsSettingsView() }
        }
        CardGroup {
          SettingsLink(title: "Harnesses", symbol: "terminal", id: "ai-harnesses") { HarnessesView() }
          SettingsLink(title: "Models", symbol: "cpu", id: "ai-models") { ModelsSettingsView() }
          SettingsLink(title: "Skills", symbol: "bolt", id: "settings-skills") { SkillsView() }
        }
      }
      CardGroup {
        SettingsLink(title: "Passwords", symbol: "key", id: "settings-logins") { LoginsView() }
        SettingsLink(title: "Usage", symbol: "chart.bar", id: "settings-usage") { UsageView() }
      }
    }
  }
}

/** Settings › Devices: your computers, their defaults, a phone, and reaching Bubble AI away from home. */
struct DevicesSettingsPage: View {
  @Environment(Store.self) private var store

  var body: some View {
    SettingsPage("Devices", id: "computers-and-devices") {
      CardGroup {
        Button { store.route = .device(id: nil) } label: {
          RowLabel(title: "Your computers", value: store.nodes.isEmpty ? nil : "\(store.nodes.count)", leading: { rowIcon("laptopcomputer") })
        }
        .buttonStyle(.plain).accessibilityIdentifier("computers-list")
        if store.canManage {
          SettingsLink(title: "Computer defaults", symbol: "slider.horizontal.3", id: "settings-agent-computers") { ComputerSettingsView() }
        }
        SettingsLink(title: "Phone", symbol: "iphone", id: "settings-mobile") { MobileSettingsView() }
        SettingsLink(title: "Away from home", symbol: "globe", id: "settings-devices") { DevicesSettingsView() }
        SettingsLink(title: "Harness setup", symbol: "wrench.and.screwdriver", id: "ai-runtimes") { AgentRuntimesView() }
      }
    }
  }
}

/** Settings › Privacy: your password and sign-ins, people, memory storage and a copy of your data. */
struct PrivacySettingsPage: View {
  @Environment(Store.self) private var store
  private var guest: Bool { store.role == "guest" }

  var body: some View {
    SettingsPage("Privacy", id: "settings-privacy") {
      CardGroup {
        SettingsLink(title: "Security", symbol: "lock", id: "settings-security") { SecuritySettingsView() }
        if !guest && (store.features.invite || store.members.count > 1) {
          SettingsLink(title: "People", symbol: "person.2", id: "settings-people") { PeopleSettingsView() }
        }
      }
      if !guest {
        CardGroup {
          if store.canManage {
            SettingsLink(title: "Memory storage", symbol: "internaldrive", id: "settings-memory-storage") { MemoryStorageView() }
          }
          SettingsLink(title: "Data", symbol: "square.and.arrow.down", id: "settings-data") { DataExportView() }
        }
      }
    }
  }
}
