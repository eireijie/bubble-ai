import { ChevronRight, X } from "lucide-react";
import "../round11-settings.css";
import { useStore } from "../store.ts";
import { goBack } from "../router.ts";
import { exploreGroups, useExploreNumbers } from "../components/ExploreMenu.tsx";

/** On the phone's tab bar already, so not in this list too. */
const TABS = new Set(["vault", "computers", "skills", "mods", "code"]);

/** Phones: Explore, opened by the compass over your chats: every page that isn't a tab. On desktops it's a menu (ExploreMenu.tsx). */
export function ExplorePage() {
  const guest = useStore((s) => s.me?.role === "guest");
  const groups = exploreGroups(useExploreNumbers(guest, 0))
    .map((g) => g.filter((r) => !TABS.has(r.key)))
    .filter((g) => g.length > 0);
  return (
    <div className="flex-1 min-h-0 overflow-y-auto">
      <div className="pf mx-auto flex w-full max-w-[520px] flex-col gap-4 px-3.5 pt-[max(0.75rem,env(safe-area-inset-top))] pb-[max(2rem,env(safe-area-inset-bottom))]">
        <header className="grid min-h-11 grid-cols-[44px_1fr_44px] items-center">
          <h1 className="col-start-2 text-center text-[17px] font-semibold">Explore</h1>
          <button type="button" onClick={() => goBack({ view: "chats" })} aria-label="Close" className="pf-round justify-self-end">
            <X size={18} strokeWidth={2} aria-hidden />
          </button>
        </header>
        {groups.map((g) => (
          <section key={g[0].key} className="pf-card">
            {g.map((r) => (
              <button key={r.key} type="button" onClick={r.run} className="pf-row">
                <span className="pf-ic" aria-hidden>
                  {r.icon}
                </span>
                <span className="min-w-0 flex-1 truncate">{r.label}</span>
                <span className="pf-val">
                  {r.hint && (r.waiting ? <span className="pf-count">{r.hint}</span> : r.hint)}
                  <ChevronRight size={14} strokeWidth={2} className="shrink-0 text-faint" aria-hidden />
                </span>
              </button>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
