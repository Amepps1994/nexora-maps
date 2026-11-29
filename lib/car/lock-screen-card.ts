/**
 * V6-NOTIF-01: ordering for the lock-screen guidance card, without any React Native import
 * so it can be tested in Node with controllable (delayed) permission/schedule/dismiss calls.
 *
 * The bug it fixes: `show()` awaited the permission check, guidance ended meanwhile and
 * `clear()` saw nothing shown yet, then the stale `show()` resumed and scheduled a card for
 * a journey that had already ended.
 *
 * The rule here: callers only state what they *want* (`want(card)` / `want(null)`), which is
 * synchronous and bumps a generation. One serial worker reconciles the notification with the
 * latest wish, and re-reads the wish after every await. So:
 *  - a card is scheduled only if it is still the wanted card after the permission check;
 *  - a dismiss is always ordered after any schedule already in flight, never before it;
 *  - when the wish changed while a schedule was in flight, the worker loops and either
 *    replaces the card or dismisses it, so no obsolete instruction is left behind.
 */

export type LockCard = { title: string; body: string };

export type LockCardPort = {
  /** Read (never ask for) the notification permission. */
  mayShow: () => Promise<boolean>;
  schedule: (card: LockCard) => Promise<void>;
  dismiss: () => Promise<void>;
};

const keyOf = (c: LockCard) => `${c.title}|${c.body}`;

export function createLockCardController(port: LockCardPort) {
  let wanted: LockCard | null = null;
  let generation = 0;
  /**
   * What may be on screen. Starts "unknown" so the first idle reconcile also removes a card
   * left by a previous app process. After a failed schedule/dismiss it is unknown again.
   */
  let displayed: { key: string } | "none" | "unknown" = "unknown";
  let running: Promise<void> | null = null;
  /** The generation the worker last finished on. */
  let settled = -1;

  async function work(): Promise<void> {
    for (;;) {
      const gen = generation;
      settled = gen;
      const target = wanted;
      if (!target) {
        if (displayed !== "none") {
          try {
            await port.dismiss();
            displayed = "none";
          } catch {
            displayed = "unknown";
          }
        }
        if (gen === generation) return;
        continue;
      }
      const key = keyOf(target);
      if (displayed !== "none" && displayed !== "unknown" && displayed.key === key) {
        if (gen === generation) return;
        continue;
      }
      let allowed = false;
      try {
        allowed = await port.mayShow();
      } catch {
        allowed = false;
      }
      // Guidance may have ended, or the instruction moved on, during the permission read.
      if (gen !== generation) continue;
      if (!allowed) return;
      try {
        await port.schedule(target);
        displayed = { key };
      } catch {
        // It may or may not be posted: a later idle wish dismisses it either way.
        displayed = "unknown";
        if (gen === generation) return;
      }
      if (gen === generation) return;
      // The wish changed while scheduling: loop to replace or dismiss what we just posted.
    }
  }

  function kick(): void {
    if (running) return;
    running = work().finally(() => {
      running = null;
      // A wish made after the worker's last check but before this callback.
      if (settled !== generation) kick();
    });
  }

  async function idle(): Promise<void> {
    while (running) await running;
  }

  return {
    /** State the wanted card (null: no card). Returns when the worker has settled. */
    want(card: LockCard | null): Promise<void> {
      const same =
        card === null ? wanted === null : wanted !== null && keyOf(wanted) === keyOf(card);
      if (!same) {
        wanted = card;
        generation += 1;
      }
      kick();
      return idle();
    },
    /** Resolves when nothing is in flight. */
    idle,
    generation: () => generation,
  };
}
