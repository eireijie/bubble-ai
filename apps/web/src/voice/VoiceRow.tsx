import { useEffect, useState } from "react";
import type { Agent, AgentSettings } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { cx } from "../components/ui.tsx";
import { BUBBLE_VOICE_CHOICES, bubbleVoice } from "./bubbleVoice.ts";
import { callLanguage, useCallPrefs } from "./prefs.ts";
import { cloudVoice, deviceVoices, ELEVEN_VOICES, LIVE_VOICE_CHOICES, liveVoice, OPENAI_VOICES, type VoiceEngine } from "./providers.ts";
import { recommendVoices } from "./VoicePicker.tsx";
import { pickDeviceVoice, speaksLanguage, type VoiceInfo } from "./voices.ts";

const SHOWN = 4;

/** The few voices to offer on a call, the one it speaks with among them, for what makes its voice there. */
export function callVoices({ engine, voices, language, handle, saved }: { engine: VoiceEngine; voices: VoiceInfo[]; language: string; handle: string; saved: AgentSettings["voice"] }): { now: string; list: { id: string; name: string }[] } {
  if (engine === "device") {
    const now = pickDeviceVoice(voices, { language, seed: handle, saved: saved?.device });
    const best = recommendVoices(voices.filter((v) => speaksLanguage(v, language)), language, SHOWN);
    const list = !now || best.some((v) => v.voiceURI === now.voiceURI) ? best : [now, ...best.slice(0, SHOWN - 1)];
    return { now: now?.voiceURI ?? "", list: list.map((v) => ({ id: v.voiceURI, name: v.name.replace(/\s*\(.*$/, "") })) };
  }
  const now = engine === "bubble" ? bubbleVoice(saved, handle) : engine === "live" ? liveVoice(saved, handle) : cloudVoice(engine, saved, handle);
  const all: { id: string; name: string }[] = engine === "bubble" ? BUBBLE_VOICE_CHOICES : engine === "live" ? LIVE_VOICE_CHOICES : engine === "openai" ? OPENAI_VOICES.map((id) => ({ id, name: id[0].toUpperCase() + id.slice(1) })) : ELEVEN_VOICES;
  const first = all.slice(0, SHOWN);
  return { now, list: first.some((v) => v.id === now) ? first : [all.find((v) => v.id === now) ?? { id: now, name: "Saved voice" }, ...first.slice(0, SHOWN - 1)] };
}

/** Voices to pick from in the middle of a call: one press and it talks in it, and keeps it. */
export function VoiceRow({ agent, engine, onTry, onClose }: { agent: Agent; engine: VoiceEngine; onTry(voice: AgentSettings["voice"]): void; onClose(): void }) {
  const [voices, setVoices] = useState<VoiceInfo[]>(deviceVoices);
  const [error, setError] = useState("");
  // the order stays as it was when the row opened, so a voice doesn't move when it's pressed
  const [order, setOrder] = useState<{ id: string; name: string }[]>([]);
  useEffect(() => {
    const update = () => setVoices(deviceVoices());
    window.speechSynthesis?.addEventListener("voiceschanged", update);
    update();
    return () => window.speechSynthesis?.removeEventListener("voiceschanged", update);
  }, []);
  const saved = agent.settings.voice;
  useCallPrefs(); // drawn again when the call's language changes
  const language = callLanguage();
  const { now, list } = callVoices({ engine, voices, language, handle: agent.handle, saved });
  useEffect(() => setOrder([]), [language]);
  useEffect(() => { if (list.length && !order.length) setOrder(list); }, [list.length, order.length]);
  const shown = order.length ? order : list;
  const put = (voice: AgentSettings["voice"]) => useStore.setState((s) => ({ agents: s.agents.map((a) => (a.id === agent.id ? { ...a, settings: { ...a.settings, voice } } : a)) }));
  const pick = async (id: string) => {
    if (id === now) return;
    const next = { ...saved, [engine]: id };
    setError("");
    put(next);
    onTry(next);
    try {
      await api("PATCH", `/api/agents/${agent.id}`, { settings: { voice: next } });
    } catch {
      put(saved);
      setError("Couldn't save the voice. Try again.");
    }
  };
  return (
    <div className="flex flex-col items-center gap-2" onKeyDown={(e) => { if (e.key === "Escape") { e.stopPropagation(); onClose(); } }}>
      <div className="flex max-w-[340px] flex-wrap justify-center gap-2 md:max-w-[640px]">
        <div role="radiogroup" aria-label={`${agent.name}'s voice`} className="contents">
          {shown.map((v) => (
            <button key={v.id} type="button" role="radio" aria-checked={v.id === now} onClick={() => void pick(v.id)} className={cx("kit-pill md:h-9 md:px-4", v.id === now && "is-main")}>{v.name}</button>
          ))}
        </div>
        <a href={`#/agents/${agent.id}/voice`} className="kit-pill bg-transparent! px-3! text-muted! hover:text-ink! md:h-9">More</a>
      </div>
      {error && <p role="alert" className="text-[13px] text-bad">{error}</p>}
    </div>
  );
}
