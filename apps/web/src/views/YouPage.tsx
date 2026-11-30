import { go } from "../router.ts";
import { SettingsView } from "./SettingsView.tsx";

/**
 * Phones: your initials (and the old More tab's address) open the Profile, one column: your places,
 * your agents and their work, the settings pages, Help and your workspace. Its close goes back home.
 */
export function YouPage() {
  return <SettingsView page={null} onBack={() => go({ view: "chats" })} />;
}
