import { envVar } from "./env.ts";

/**
 * Which Bubble this process belongs to. Bubble Beta is installed beside the released one, often on the same computer,
 * so everything two copies would fight over is different for it: its folder, port, name on the Wi-Fi, Tailscale
 * addresses and the names of its agents' computers. The desktop app sets BUBBLE_CHANNEL for what it starts
 * (apps/desktop/src/identity.cjs, which has the same values; its test compares them).
 */
export interface BubbleChannel {
  beta: boolean;
  /** the folder in the person's home */
  stateDir: string;
  port: number;
  /** what a person types in a terminal; the desktop app puts it there (apps/desktop/src/commands.cjs) */
  command: string;
  /** what it's announced as on the local network (DNS-SD, without the underscore) */
  bonjour: string;
  /** what the names of agents' computers start with */
  vm: string;
  /** Tailscale's https ports: the private address, and the door cloud apps come in by */
  tailscale: { private: number; door: number };
}

export const RELEASE_CHANNEL: BubbleChannel = { beta: false, stateDir: ".bubble-ai", port: 4747, command: "bubble-ai", bonjour: "wisp", vm: "wisp", tailscale: { private: 443, door: 8443 } };
/** Tailscale only makes 443, 8443 and 10000 public, and the released Bubble uses the first two. */
export const BETA_CHANNEL: BubbleChannel = { beta: true, stateDir: ".bubble-beta", port: 4757, command: "bubble-beta", bonjour: "bubble-beta", vm: "bubblebeta", tailscale: { private: 8444, door: 10000 } };

export const channel = (env?: Record<string, string | undefined>): BubbleChannel => (envVar("CHANNEL", env ?? (typeof process === "undefined" ? {} : process.env)) === "beta" ? BETA_CHANNEL : RELEASE_CHANNEL);
