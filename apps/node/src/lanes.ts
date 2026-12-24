/**
 * What each agent has going on this device, in lanes. Work in one lane goes one at a time, in the
 * order it came, so a chat's harness session stays in step; lanes of the same agent go side by side
 * (its main chat and each session its person opened beside it). At most `atOnce` for one agent: the
 * rest wait for a place, first come first served.
 */
export const AT_ONCE = 4;

interface Agent {
  tails: Map<string, Promise<void>>;
  going: number;
  waiting: (() => void)[];
}

export class Lanes {
  private agents = new Map<string, Agent>();

  constructor(private atOnce = AT_ONCE) {}

  /** Run `work` after what's ahead of it in its lane, once the agent has a place free. Settles as `work` does. */
  run(agentId: string, lane: string, work: () => Promise<void>): Promise<void> {
    let agent = this.agents.get(agentId);
    if (!agent) this.agents.set(agentId, (agent = { tails: new Map(), going: 0, waiting: [] }));
    const a = agent;
    const mine = (a.tails.get(lane) ?? Promise.resolve()).then(async () => {
      if (a.going < this.atOnce) a.going++;
      // handed the place of whoever ends next, so `going` stays as it is
      else await new Promise<void>((free) => a.waiting.push(free));
      try {
        await work();
      } finally {
        const next = a.waiting.shift();
        if (next) next();
        else a.going--;
      }
    });
    // one that failed doesn't stop the next in its lane
    const tail = mine.then(
      () => {},
      () => {},
    );
    a.tails.set(lane, tail);
    void tail.then(() => {
      if (a.tails.get(lane) === tail) a.tails.delete(lane);
      if (!a.tails.size && this.agents.get(agentId) === a) this.agents.delete(agentId);
    });
    return mine;
  }

  /** Whether an agent has anything going or waiting here. */
  has(agentId: string): boolean {
    return this.agents.has(agentId);
  }
}
