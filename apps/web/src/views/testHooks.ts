/**
 * A component run by hand in a test, without a DOM library: its hooks keep their state between
 * renders and its effects run after each one, while child elements stay as they are. Mock React with
 * `vi.mock("react", async (original) => (await import("./testHooks.ts")).hookMocks(await original()))`.
 * Nothing here may import React: the mock of React imports this.
 */

interface Instance {
  index: number;
  values: any[];
  effects: (() => void)[];
  changed: boolean;
}
let active: Instance | null = null;

export function hookMocks(real: typeof import("react")) {
  const slot = () => {
    const h = active!;
    return [h, h.index++] as const;
  };
  return {
    ...real,
    useState(initial: unknown) {
      const [h, i] = slot();
      if (!(i in h.values)) h.values[i] = typeof initial === "function" ? (initial as () => unknown)() : initial;
      return [h.values[i], (value: unknown) => {
        const next = typeof value === "function" ? (value as (v: unknown) => unknown)(h.values[i]) : value;
        if (!Object.is(next, h.values[i])) h.changed = true;
        h.values[i] = next;
      }];
    },
    useRef(initial: unknown) {
      const [h, i] = slot();
      return (h.values[i] ??= { current: initial });
    },
    useEffect(effect: () => unknown, deps?: unknown[]) {
      const [h, i] = slot();
      const was = h.values[i];
      if (!was || !deps || deps.length !== was.deps?.length || deps.some((d, n) => !Object.is(d, was.deps[n]))) {
        h.effects.push(() => {
          h.values[i]?.cleanup?.();
          const cleanup = effect();
          h.values[i] = { deps, cleanup: typeof cleanup === "function" ? cleanup : undefined };
        });
      }
    },
    useMemo: (fn: () => unknown) => fn(),
    useCallback: (fn: unknown) => fn,
    useSyncExternalStore: (_subscribe: unknown, snapshot: () => unknown) => snapshot(),
    useImperativeHandle(ref: { current: unknown } | null, create: () => unknown) {
      if (ref && typeof ref === "object") ref.current = create();
    },
  };
}

export interface Mounted {
  tree: any;
  render(): any;
  dispose(): void;
}

export function mount(render: () => any): Mounted {
  const h: Instance = { index: 0, values: [], effects: [], changed: false };
  const m: Mounted = {
    tree: null,
    render() {
      for (let n = 0; n < 15; n++) {
        h.index = 0;
        h.changed = false;
        const outer = active;
        active = h;
        try {
          m.tree = render();
        } finally {
          active = outer;
        }
        h.effects.splice(0).forEach((effect) => effect());
        if (!h.changed) return m.tree;
      }
      throw new Error("Component did not settle");
    },
    dispose() {
      h.values.forEach((v) => v?.cleanup?.());
      h.values = [];
    },
  };
  m.render();
  return m;
}

/** Every element in a tree, depth first, without rendering components. */
export function elements(node: any, out: any[] = []): any[] {
  if (Array.isArray(node)) node.forEach((n) => elements(n, out));
  else if (node && typeof node === "object" && "props" in node) {
    out.push(node);
    elements(node.props.children, out);
  }
  return out;
}
export const find = (node: any, test: (el: any) => boolean) => elements(node).find(test);
/** The words an element shows, from its text children. */
export const words = (node: any): string =>
  Array.isArray(node) ? node.map(words).join("") : typeof node === "string" || typeof node === "number" ? String(node) : node && typeof node === "object" && "props" in node ? words(node.props.children) : "";
