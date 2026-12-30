/**
 * The message box alone, in a window of its own beside what was pointed at (a Mac): the things
 * pointed at, the words, suggestions, then the agent (who it goes to), the mic and Send. The window
 * is as tall as what's in it, menus and an opened picture included; around the box it's clear.
 */
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { Loader2 } from "lucide-react";
import type { ScreenPick } from "@bubble-ai/core";
import { startSession } from "../sessions.ts";
import { Composer } from "./ChannelView.tsx";
import "./compact.css";

/** Room the window makes for a picture opened from a chip. */
const PICTURE = 520;

/** How tall the window has to be: the box (with the room beside it above and below too), what's open under it, and a picture. */
export function boxHeight(root: HTMLElement, width: number): number {
  const box = root.querySelector(".msgbox") ?? root;
  const top = box.getBoundingClientRect().top;
  let bottom = box.getBoundingClientRect().bottom;
  for (const open of root.querySelectorAll(".m-menu, [role=menu], [role=listbox]")) bottom = Math.max(bottom, open.getBoundingClientRect().bottom);
  if (document.querySelector(".pick-viewer")) bottom = Math.max(bottom, top + PICTURE);
  return Math.ceil(bottom - top + 2 * Math.max(0, (width - 440) / 2));
}

/**
 * Tell the desktop app how tall the box is: first once what was pointed at and typed is in it, then
 * whenever it changes. The window shows with the first, so it's never left hidden for long.
 */
function useFit(root: RefObject<HTMLDivElement | null>) {
  useEffect(() => {
    const bridge = window.wispDesktop?.chatWindow;
    const el = root.current;
    if (!bridge?.fit || !el) return;
    let frame = 0;
    let last = 0;
    let ready = false;
    let watched: Element | null = null;
    const size = new ResizeObserver(() => soon());
    const measure = () => {
      frame = 0;
      // the box itself is replaced once its chat is here
      const box = el.querySelector(".msgbox");
      if (box && box !== watched) {
        size.disconnect();
        size.observe((watched = box));
      }
      ready ||= !!el.querySelector(".pick-chip, .asked-file, [role=alert]") || !!el.querySelector("textarea")?.value;
      if (!ready) return;
      const height = boxHeight(el, window.innerWidth);
      if (height !== last) bridge.fit!((last = height));
    };
    const soon = () => void (frame ||= requestAnimationFrame(measure));
    // menus, lists and the opened picture come and go without the box changing size
    const tree = new MutationObserver(soon);
    tree.observe(document.body, { subtree: true, childList: true, attributes: true, characterData: true });
    const late = setTimeout(() => ((ready = true), soon()), 1000);
    soon();
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(late);
      size.disconnect();
      tree.disconnect();
    };
  }, []);
}

export function MessageBox({ chat, agentId, name, who, problem, onPosted }: {
  /** the chat the box's words go to (a thread, a new session), once it's open here */
  chat: { channelId: string; threadId: string | null; fresh?: boolean } | null;
  agentId: string | null;
  name: string;
  /** the agent switcher, in the + menu's place */
  who: ReactNode;
  /** why the chat couldn't open, with how to try again */
  problem: ReactNode;
  onPosted: () => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  useFit(root);
  // the window is clear around the box
  useEffect(() => {
    document.documentElement.dataset.box = "";
    return () => void delete document.documentElement.dataset.box;
  }, []);
  const session = chat?.fresh && agentId ? (text: string, files: string[], picks?: ScreenPick[]) => startSession(agentId, chat.channelId, text, files, picks) : undefined;
  return (
    <div ref={root} className="compact-box type-chat">
      {chat ? (
        <>
          <Composer key={chat.channelId} channelId={chat.channelId} threadId={chat.threadId ?? undefined} agentId={agentId ?? undefined} placeholder={`Message ${name}`} layout="box" quiet who={who} onSend={session} onPosted={onPosted} />
          {problem}
        </>
      ) : (
        <div className="msgbox msgbox-wait">
          {problem ?? (
            <span role="status">
              <Loader2 size={16} className="animate-spin" />
              <span className="sr-only">Loading…</span>
            </span>
          )}
        </div>
      )}
    </div>
  );
}
