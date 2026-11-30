import { useRef, useState } from "react";
import type { User } from "@bubble-ai/core";
import { api } from "../api.ts";
import { useStore } from "../store.ts";
import { LookPhoto, lookPhotoId, uploadFace } from "./lookPhoto.tsx";

/** "Ada Lovelace" → "AL": what shows for a person with no picture. */
export function initialsOf(name: string): string {
  return (
    name
      .split(/\s+/)
      .map((p) => p[0])
      .slice(0, 2)
      .join("")
      .toUpperCase() || "?"
  );
}

/** A person's picture ("/api/files/<id>") by their id: you, or anyone in this workspace; null when they have none. */
export function usePersonPhoto(userId: string | null | undefined): string | null {
  return useStore((s) => (!userId ? null : s.me?.user.id === userId ? (s.me.user.photo ?? null) : (s.members.find((m) => m.id === userId)?.photo ?? null)));
}

/**
 * A person's face inside a round frame the caller styles (the rail's lens, the Profile's circle):
 * their picture filling it, or their initials. Agents never use this; they have bubbles.
 */
export function PersonFace({ name, photo, size }: { name: string; photo: string | null | undefined; size: number | "fill" }) {
  const id = lookPhotoId(photo);
  if (!id) return <span>{initialsOf(name)}</span>;
  return size === "fill" ? <LookPhoto id={id} size={0} style={{ width: "100%", height: "100%" }} /> : <LookPhoto id={id} size={size} />;
}

/** Saves your picture (PATCH /api/me); null goes back to your initials. You and the people list update at once. */
export async function savePhoto(photo: string | null): Promise<void> {
  const user = await api<User>("PATCH", "/api/me", { photo });
  useStore.setState((s) => ({
    me: s.me ? { ...s.me, user: { ...s.me.user, ...user } } : s.me,
    members: s.members.map((m) => (m.id === user.id ? { ...m, photo: user.photo ?? null } : m)),
  }));
}

/**
 * Your face as a button, filling the round frame `className` draws: a click picks a photo, squares
 * and uploads it like an agent's face (lookPhoto.tsx), and saves it as your picture. A small camera
 * sits on its edge (.person-cam).
 */
export function YourPhotoButton({ className, onError }: { className?: string; onError?: (message: string | null) => void }) {
  const me = useStore((s) => s.me)!;
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const pick = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    onError?.(null);
    try {
      await savePhoto(await uploadFace(file));
    } catch (err) {
      onError?.((err as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button type="button" onClick={() => input.current?.click()} disabled={busy} aria-label={me.user.photo ? "Change photo" : "Add a photo"} title={me.user.photo ? "Change photo" : "Add a photo"} className={className} style={{ position: "relative", opacity: busy ? 0.6 : undefined }}>
        <PersonFace name={me.user.name} photo={me.user.photo} size="fill" />
        <span className="person-cam" aria-hidden>
          <CameraLine />
        </span>
      </button>
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg,image/gif,image/webp,image/avif,image/bmp"
        hidden
        onChange={(e) => {
          void pick(e.currentTarget.files?.[0]);
          e.currentTarget.value = "";
        }}
      />
    </>
  );
}

function CameraLine() {
  return (
    <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
      <path d="M4 8h3l2-3h6l2 3h3v11H4z" />
      <circle cx="12" cy="13" r="3.5" />
    </svg>
  );
}
