/**
 * V6-QA-01: a small hooks runtime, so the real JourneyMap component and useNexora hook can run
 * in Node without a native renderer (the repository has no React test renderer, and adding one
 * would be a dependency change). Tests swap it in for "react" with vi.mock.
 *
 * It follows React's rules where these seams depend on them:
 * - state updates bail out on Object.is; updates during render re-run the render at once;
 * - after each render, refs are attached, then layout effects, then passive effects run, each
 *   cleaning up first when its dependencies changed; updates they make render again;
 * - updates from outside (timers, promises, store notifications) render on the next microtask,
 *   batched; `act` batches synchronously;
 * - useSyncExternalStore reads the snapshot during render and re-renders on a changed snapshot;
 * - unmount runs every cleanup and ignores later updates.
 * It renders one component (the root). Host elements and child components are returned as
 * plain element objects and are not called; tests find them with `findAll` and call their
 * props (onMessage, onPress) the way the native view would. A host element whose `key`
 * changes is a new native view: `refFor` gives the test a fresh handle for each key.
 */

type Deps = readonly unknown[] | undefined;
type Cleanup = void | (() => void);
type Effect = {
  layout: boolean;
  create: () => Cleanup;
  deps: Deps;
  cleanup?: () => void;
  pending: boolean;
};
type StoreSlot = {
  subscribe: (cb: () => void) => () => void;
  getSnapshot: () => unknown;
  value: unknown;
  unsubscribe?: () => void;
  subscribed?: (cb: () => void) => () => void;
};
type Slot = {
  value?: unknown;
  deps?: Deps;
  effect?: Effect;
  store?: StoreSlot;
};

export type Element = {
  type: unknown;
  key: string | null;
  props: Record<string, unknown> & { children?: unknown };
};

const depsChanged = (a: Deps, b: Deps) =>
  !a || !b || a.length !== b.length || a.some((v, i) => !Object.is(v, b[i]));

let current: Root<unknown, unknown> | null = null;

function active(): Root<unknown, unknown> {
  if (!current) throw new Error("Hooks can only be called inside a component (mini-react).");
  return current;
}

export class Root<P, R> {
  private slots: Slot[] = [];
  private index = 0;
  private rendering = false;
  private renderPhaseUpdate = false;
  private flushing = false;
  private batching = 0;
  private scheduled = false;
  private dirty = false;
  mounted = true;
  renders = 0;
  output!: R;
  /** Thrown by a render or effect scheduled outside act(); rethrown by the next settle(). */
  error: unknown = null;

  constructor(
    private component: (props: P) => R,
    public props: P,
    private attachRefs?: (output: R) => void,
  ) {}

  update(props: P) {
    this.props = props;
    this.dirty = true;
    this.flush();
  }

  markDirty() {
    if (!this.mounted) return;
    if (this.rendering) {
      this.renderPhaseUpdate = true;
      return;
    }
    this.dirty = true;
    if (this.flushing || this.batching) return;
    if (this.scheduled) return;
    this.scheduled = true;
    queueMicrotask(() => {
      this.scheduled = false;
      try {
        if (this.dirty) this.flush();
      } catch (e) {
        this.error = e;
      }
    });
  }

  act<T>(fn: () => T): T {
    this.batching++;
    try {
      return fn();
    } finally {
      this.batching--;
      if (!this.batching && this.dirty) this.flush();
    }
  }

  flush() {
    if (!this.mounted || this.flushing) return;
    this.flushing = true;
    try {
      let rounds = 0;
      do {
        if (++rounds > 100) throw new Error("mini-react: updates did not settle (effect loop?)");
        this.dirty = false;
        this.renderOnce();
        this.attachRefs?.(this.output);
        this.runEffects(true);
        this.runEffects(false);
        this.subscribeStores();
      } while (this.dirty && this.mounted);
    } finally {
      this.flushing = false;
    }
  }

  private renderOnce() {
    let passes = 0;
    do {
      if (++passes > 50) throw new Error("mini-react: too many re-renders during render");
      this.renderPhaseUpdate = false;
      this.index = 0;
      const previous = current;
      current = this as Root<unknown, unknown>;
      this.rendering = true;
      try {
        this.output = this.component(this.props);
      } finally {
        this.rendering = false;
        current = previous;
      }
      this.renders++;
    } while (this.renderPhaseUpdate);
  }

  private runEffects(layout: boolean) {
    for (const slot of this.slots) {
      const e = slot.effect;
      if (!e || e.layout !== layout || !e.pending) continue;
      e.pending = false;
      e.cleanup?.();
      const result = e.create();
      e.cleanup = typeof result === "function" ? result : undefined;
    }
  }

  private subscribeStores() {
    for (const slot of this.slots) {
      const s = slot.store;
      if (!s || s.subscribed === s.subscribe) continue;
      s.unsubscribe?.();
      s.subscribed = s.subscribe;
      s.unsubscribe = s.subscribe(() => {
        if (!Object.is(s.getSnapshot(), s.value)) this.markDirty();
      });
      // A change between render and subscribe is not lost.
      if (!Object.is(s.getSnapshot(), s.value)) this.markDirty();
    }
  }

  unmount() {
    if (!this.mounted) return;
    this.mounted = false;
    for (const slot of this.slots) {
      slot.effect?.cleanup?.();
      slot.store?.unsubscribe?.();
    }
  }

  /** Let promises, microtask renders and their effects finish. */
  async settle(rounds = 10) {
    for (let i = 0; i < rounds; i++) await Promise.resolve();
    if (this.error) {
      const e = this.error;
      this.error = null;
      throw e;
    }
  }

  // ---- hooks ----
  slot(): Slot {
    const i = this.index++;
    return (this.slots[i] ??= {});
  }
}

export function useState<S>(init: S | (() => S)) {
  const root = active();
  const slot = root.slot();
  if (!("value" in slot)) {
    slot.value = typeof init === "function" ? (init as () => S)() : init;
    slot.deps = [
      (action: S | ((prev: S) => S)) => {
        const next =
          typeof action === "function" ? (action as (prev: S) => S)(slot.value as S) : action;
        if (Object.is(next, slot.value)) return;
        slot.value = next;
        root.markDirty();
      },
    ];
  }
  return [slot.value as S, (slot.deps as unknown[])[0] as (a: S | ((p: S) => S)) => void] as const;
}

export function useReducer<S, A>(
  reducer: (s: S, a: A) => S,
  initialArg: S,
  init?: (arg: S) => S,
) {
  const [state, setState] = useState<S>(() => (init ? init(initialArg) : initialArg));
  const ref = useRef(reducer);
  ref.current = reducer;
  const dispatch = useRef((action: A) => setState((s) => ref.current(s, action))).current;
  return [state, dispatch] as const;
}

export function useRef<T>(initial: T) {
  const slot = active().slot();
  if (!("value" in slot)) slot.value = { current: initial };
  return slot.value as { current: T };
}

export function useMemo<T>(factory: () => T, deps: Deps): T {
  const slot = active().slot();
  if (!("value" in slot) || depsChanged(slot.deps, deps)) {
    slot.value = factory();
    slot.deps = deps;
  }
  return slot.value as T;
}

export function useCallback<T>(fn: T, deps: Deps): T {
  return useMemo(() => fn, deps);
}

function effectHook(layout: boolean, create: () => Cleanup, deps?: Deps) {
  const slot = active().slot();
  if (!slot.effect) {
    slot.effect = { layout, create, deps, pending: true };
    return;
  }
  if (depsChanged(slot.effect.deps, deps)) {
    slot.effect.create = create;
    slot.effect.deps = deps;
    slot.effect.pending = true;
  }
}

export function useEffect(create: () => Cleanup, deps?: Deps) {
  effectHook(false, create, deps);
}
export function useLayoutEffect(create: () => Cleanup, deps?: Deps) {
  effectHook(true, create, deps);
}
export const useInsertionEffect = useLayoutEffect;

export function useSyncExternalStore<T>(
  subscribe: (cb: () => void) => () => void,
  getSnapshot: () => T,
): T {
  const slot = active().slot();
  const value = getSnapshot();
  if (!slot.store) slot.store = { subscribe, getSnapshot, value };
  slot.store.subscribe = subscribe;
  slot.store.getSnapshot = getSnapshot;
  slot.store.value = value;
  return value;
}

type Context<T> = { _currentValue: T; Provider: unknown; Consumer: unknown };
export function createContext<T>(value: T): Context<T> {
  return { _currentValue: value, Provider: "Context.Provider", Consumer: "Context.Consumer" };
}
export function useContext<T>(context: Context<T>): T {
  return context._currentValue;
}

let ids = 0;
export function useId() {
  const slot = active().slot();
  if (!("value" in slot)) slot.value = `:r${ids++}:`;
  return slot.value as string;
}

export const Fragment = Symbol.for("react.fragment");

export function createElement(
  type: unknown,
  props: Record<string, unknown> | null,
  ...children: unknown[]
): Element {
  const { key, ...rest } = props ?? {};
  if (children.length) rest.children = children.length === 1 ? children[0] : children;
  return { type, key: key == null ? null : String(key), props: rest };
}

export function jsx(type: unknown, props: Record<string, unknown>, key?: unknown): Element {
  const { key: propKey, ...rest } = props ?? {};
  const k = key ?? propKey;
  return { type, key: k == null ? null : String(k), props: rest };
}
export const jsxs = jsx;
export const jsxDEV = jsx;

export const memo = <T>(c: T) => c;
export const forwardRef = <T>(render: T) => render;
export const startTransition = (fn: () => void) => fn();
export const Children = {
  toArray: (c: unknown) => (Array.isArray(c) ? c.flat(Infinity) : c == null ? [] : [c]),
};

const React = {
  useState,
  useReducer,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useInsertionEffect,
  useSyncExternalStore,
  createContext,
  useContext,
  useId,
  Fragment,
  createElement,
  memo,
  forwardRef,
  startTransition,
  Children,
};
export default React;

// ---- test helpers ----

export function mount<P, R>(
  component: (props: P) => R,
  props: P,
  options: { attachRefs?: (output: R) => void } = {},
): Root<P, R> {
  const root = new Root(component, props, options.attachRefs);
  root.flush();
  return root;
}

/** Every element in a rendered tree whose type matches. */
export function findAll(tree: unknown, match: (e: Element) => boolean): Element[] {
  const out: Element[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (!node || typeof node !== "object" || !("props" in node)) return;
    const e = node as Element;
    if (match(e)) out.push(e);
    walk(e.props.children);
  };
  walk(tree);
  return out;
}

/** Visible text in a rendered tree. */
export function textOf(tree: unknown): string {
  const parts: string[] = [];
  const walk = (node: unknown) => {
    if (Array.isArray(node)) return node.forEach(walk);
    if (typeof node === "string" || typeof node === "number") return void parts.push(String(node));
    if (!node || typeof node !== "object" || !("props" in node)) return;
    walk((node as Element).props.children);
  };
  walk(tree);
  return parts.join(" ");
}
