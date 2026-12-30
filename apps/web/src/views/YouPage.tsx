import { go } from "../router.ts";
import { SettingsView } from "./SettingsView.tsx";

/**
 * Phones: your initials (and the old More tab's address) open your settings, and nothing else; every
 * other page that isn't a tab is in Explore (ExplorePage.tsx). Its close goes back home.
 */
export function YouPage() {
  return <SettingsView page={null} onBack={() => go({ view: "chats" })} />;
}
