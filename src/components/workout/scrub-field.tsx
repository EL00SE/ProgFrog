"use client";

import * as React from "react";
import { flushSync } from "react-dom";

import { tick } from "@/lib/haptics";
import { type WeightUnit } from "@/lib/training";
import { cn } from "@/lib/utils";
import { Popover, PopoverAnchor, PopoverContent } from "@/components/ui/popover";
import {
  fmt,
  listValues,
  matchTypeahead,
  maxFor,
  neighbour,
  notchRange,
  type ScrubKind,
  stepFor,
  stepFrom,
  targetStart,
} from "@/components/workout/scrub-math";

/**
 * Finger travel per notch. Deliberately unhurried (the user found 14px too
 * twitchy): 2.5 kg is a 90px swipe, and a flick covers more.
 */
const PX: Record<ScrubKind, number> = { weight: 18, reps: 20 };
/**
 * The gap between neighbouring numbers on the line — wider than a notch of
 * finger travel, so they don't collide. The line moves with the finger, just
 * a little faster.
 */
const GAP: Record<ScrubKind, number> = { weight: 37, reps: 26 };
/** The line shows the value and this many neighbours either side. */
const REACH = 2;
const SLOTS = Array.from({ length: REACH * 2 + 1 }, (_, i) => i - REACH);
/** Movement before a press counts as a swipe rather than a tap. */
const SLOP = 6;
/**
 * Momentum decay per ms once a flick is let go. A glide carries ~100× the
 * release speed in px — so the fastest flick (MAX_FLICK) runs ~11 notches
 * (5.5 kg); a normal one a handful. Bigger jumps are what the list is for.
 */
const FRICTION = 0.99;
const MAX_FLICK = 2;
/** A release faster than this (px/ms) glides on; slower just settles. */
const MIN_FLICK = 0.3;
/** Arrow-key nudges save this long after the last one. */
const KEY_COMMIT_MS = 500;
/** Ticks closer together than this are dropped — a fast glide would buzz. */
const TICK_GAP_MS = 35;
const EASE = "180ms cubic-bezier(0.2, 0, 0, 1)";
/** The gesture clock (shared with rAF timestamps). Only ever read from handlers. */
const clock = () => performance.now();

const KEY_STEPS: Record<string, number> = {
  ArrowUp: 1,
  ArrowRight: 1,
  ArrowDown: -1,
  ArrowLeft: -1,
  PageUp: 10,
  PageDown: -10,
};

/**
 * A number on the line `d` places from the middle (negative is left, the
 * smaller side): further out it's smaller and fainter, like a picker drum.
 */
function slotStyle(d: number, gap: number) {
  const far = Math.min(Math.abs(d), 1.5);
  return {
    transform: `translate(calc(${d * gap}px - 50%), -50%) scale(${1 - 0.4 * far})`,
    opacity: String(Math.max(0, 1 - 0.65 * Math.abs(d))),
  };
}

type Gesture = {
  id: number;
  x0: number;
  y0: number;
  /** "scroll": an up / down drag — the page's, not ours, and not a tap. */
  mode: "pending" | "scrub" | "scroll";
  /** The value when the press began, and how many notches it can go down / up. */
  base: number;
  lo: number;
  hi: number;
  lastX: number;
  lastT: number;
  /** Smoothed finger speed, px/ms. */
  v: number;
  /** This press only stopped a glide — it isn't a tap. */
  stoppedGlide: boolean;
  openAtDown: boolean;
};

/**
 * The weight / reps box: a little number line, smallest on the left
 * (82 · 82.5 · 83). Swipe it sideways to slide the line a notch at a time
 * (0.5 kg, 1 lb or 1 rep) — swipe left and the bigger numbers come into the
 * middle — each notch ticks, and a flick glides on. Tap it for a dropdown of
 * every value, opened at the current one.
 *
 * Up / down is left to the page, which scrolls as normal (`touch-action:
 * pan-y`). The new value is saved once, when the gesture ends — not on every
 * notch.
 */
export function ScrubField({
  kind,
  value,
  unit,
  placeholder,
  disabled = false,
  onPick,
}: {
  kind: ScrubKind;
  value: number;
  unit: WeightUnit;
  /** Shown faintly while the value is 0 (a rep target, "8-12"). */
  placeholder?: string;
  disabled?: boolean;
  /** A new value, once — at the end of a swipe, a pick, or a burst of arrow keys. */
  onPick: (value: number) => void;
}) {
  const step = stepFor(kind, unit);
  const max = maxFor(kind, unit);
  const px = PX[kind];
  const gap = GAP[kind];

  const boxRef = React.useRef<HTMLDivElement>(null);
  const slotsRef = React.useRef<(HTMLSpanElement | null)[]>([]);
  const [openState, setOpen] = React.useState(false);
  // Never open while disabled (a finish / discard is in flight).
  const open = openState && !disabled;
  const [scrubbing, setScrubbing] = React.useState(false);
  const openedByKey = React.useRef(false);

  // While dialling, the box shows its own number; the rest of the time, the prop.
  const [live, setLive] = React.useState<number | null>(null);
  const shown = live ?? value;
  const cur = React.useRef(value);
  const valueRef = React.useRef(value);
  const liveRef = React.useRef(live);
  const onPickRef = React.useRef(onPick);
  React.useEffect(() => {
    valueRef.current = value;
    liveRef.current = live;
    onPickRef.current = onPick;
  });

  const g = React.useRef<Gesture | null>(null);
  const glide = React.useRef(0);
  const keyTimer = React.useRef(0);
  const lastTick = React.useRef(0);

  /** Slide the line `frac` of a notch past the shown value (positive = up, leftwards). */
  function paint(frac: number, animate = false) {
    SLOTS.forEach((k) => {
      const el = slotsRef.current[k + REACH];
      if (!el) return;
      const s = slotStyle(k - frac, gap);
      el.style.transition = animate ? `transform ${EASE}, opacity ${EASE}` : "none";
      el.style.transform = s.transform;
      el.style.opacity = s.opacity;
    });
  }

  function show(v: number, haptics: boolean) {
    if (v === cur.current) return;
    cur.current = v;
    liveRef.current = v;
    // Now, not next frame: the line's numbers and their positions move together.
    flushSync(() => setLive(v));
    if (!haptics) return;
    const now = clock();
    if (now - lastTick.current > TICK_GAP_MS) {
      lastTick.current = now;
      tick();
    }
  }

  /** Hand the dialled value back, once, and go back to showing the prop. */
  function finish() {
    window.clearTimeout(keyTimer.current);
    const v = cur.current;
    liveRef.current = null;
    setLive(null);
    if (v !== valueRef.current) onPickRef.current(v);
  }

  function stopGlide() {
    cancelAnimationFrame(glide.current);
    glide.current = 0;
  }

  function settle() {
    stopGlide();
    g.current = null;
    setScrubbing(false);
    paint(0, true);
    finish();
  }

  /**
   * Dial to `dx` px from where the press began — leftwards (negative) is up.
   * Returns true once it's pinned at 0 or the top.
   */
  function scrubTo(gs: Gesture, dx: number) {
    const n = Math.min(gs.hi, Math.max(gs.lo, -dx / px));
    const k = Math.round(n);
    show(stepFrom(gs.base, k, step, max), true);
    paint(n - k);
    return n === gs.lo || n === gs.hi;
  }

  function startGlide(gs: Gesture, dx: number, v: number) {
    let last = clock();
    const frame = (now: number) => {
      const dt = Math.min(48, now - last);
      last = now;
      dx += v * dt;
      v *= Math.pow(FRICTION, dt);
      const pinned = scrubTo(gs, dx);
      if (Math.abs(v) < 0.02 || pinned) settle();
      else glide.current = requestAnimationFrame(frame);
    };
    glide.current = requestAnimationFrame(frame);
  }

  function onPointerDown(e: React.PointerEvent<HTMLDivElement>) {
    if (disabled || (e.pointerType === "mouse" && e.button !== 0)) return;
    // A touch stops a glide where it is, like a scroll view — and isn't a tap.
    const wasGliding = glide.current !== 0;
    if (wasGliding) settle();
    const from = liveRef.current ?? (wasGliding ? cur.current : valueRef.current);
    cur.current = from;
    const [lo, hi] = notchRange(from, step, max);
    g.current = {
      id: e.pointerId,
      x0: e.clientX,
      y0: e.clientY,
      mode: "pending",
      base: from,
      lo,
      hi,
      lastX: e.clientX,
      lastT: e.timeStamp,
      v: 0,
      stoppedGlide: wasGliding,
      openAtDown: open,
    };
  }

  function onPointerMove(e: React.PointerEvent<HTMLDivElement>) {
    const gs = g.current;
    if (!gs || e.pointerId !== gs.id || glide.current) return;
    const dx = e.clientX - gs.x0;
    const dy = e.clientY - gs.y0;
    if (gs.mode === "pending") {
      if (Math.abs(dx) > SLOP && Math.abs(dx) >= Math.abs(dy)) {
        gs.mode = "scrub";
        try {
          e.currentTarget.setPointerCapture(e.pointerId);
        } catch {
          /* not supported — the swipe still works while it stays on the box */
        }
        setScrubbing(true);
        setOpen(false);
      } else if (Math.abs(dy) > SLOP) {
        gs.mode = "scroll"; // the page is scrolling — leave it be
        return;
      } else {
        return;
      }
    }
    if (gs.mode !== "scrub") return;
    const dt = e.timeStamp - gs.lastT;
    if (dt > 0) gs.v = gs.v * 0.6 + ((e.clientX - gs.lastX) / dt) * 0.4;
    gs.lastX = e.clientX;
    gs.lastT = e.timeStamp;
    scrubTo(gs, dx);
  }

  function onPointerUp(e: React.PointerEvent<HTMLDivElement>) {
    const gs = g.current;
    if (!gs || e.pointerId !== gs.id) return;
    if (gs.mode === "scrub") {
      // Held still before letting go: no flick, however fast it was moving.
      const v = e.timeStamp - gs.lastT > 80 ? 0 : gs.v;
      if (Math.abs(v) > MIN_FLICK) {
        startGlide(gs, e.clientX - gs.x0, Math.max(-MAX_FLICK, Math.min(MAX_FLICK, v)));
      } else {
        settle();
      }
      return;
    }
    g.current = null;
    if (gs.mode === "pending" && !gs.stoppedGlide) {
      openedByKey.current = false;
      setOpen(!gs.openAtDown);
    }
  }

  function onPointerCancel(e: React.PointerEvent<HTMLDivElement>) {
    const gs = g.current;
    if (!gs || e.pointerId !== gs.id) return;
    if (gs.mode === "scrub") settle();
    else g.current = null;
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    if (disabled) return;
    const by = KEY_STEPS[e.key];
    if (by || e.key === "Home") {
      e.preventDefault();
      const from = liveRef.current ?? valueRef.current;
      cur.current = from;
      show(e.key === "Home" ? 0 : stepFrom(from, by, step, max), false);
      window.clearTimeout(keyTimer.current);
      keyTimer.current = window.setTimeout(finish, KEY_COMMIT_MS);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      openedByKey.current = true;
      setOpen(true);
    }
  }

  function pick(v: number) {
    tick();
    setOpen(false);
    window.clearTimeout(keyTimer.current);
    cur.current = v;
    liveRef.current = null;
    setLive(null);
    if (v !== valueRef.current) onPickRef.current(v);
  }

  // Leaving mid-dial (the row deleted, the page left) still saves what was dialled.
  React.useEffect(
    () => () => {
      cancelAnimationFrame(glide.current);
      window.clearTimeout(keyTimer.current);
      const v = liveRef.current;
      if (v !== null && v !== valueRef.current) onPickRef.current(v);
    },
    [],
  );

  const unitLabel = unit.toLowerCase();
  const empty = shown === 0;
  // An empty set shows its target alone — no numbers either side.
  const target = empty && placeholder ? placeholder : null;
  const listCenter = empty ? (targetStart(placeholder) ?? 0) : shown;
  const label = kind === "weight" ? `Weight (${unitLabel})` : "Reps";

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverAnchor asChild>
        <div
          ref={boxRef}
          role="spinbutton"
          tabIndex={disabled ? -1 : 0}
          aria-label={label}
          aria-valuenow={shown}
          aria-valuemin={0}
          aria-valuemax={max}
          aria-valuetext={
            kind === "weight"
              ? `${fmt(shown)} ${unitLabel}`
              : target
                ? `Not logged — target ${target}`
                : `${fmt(shown)} reps`
          }
          aria-disabled={disabled || undefined}
          data-pressable={disabled ? undefined : ""}
          data-noswipe=""
          data-scrubbing={scrubbing || undefined}
          data-open={open || undefined}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={onPointerCancel}
          onKeyDown={onKeyDown}
          onContextMenu={(e) => e.preventDefault()}
          className={cn(
            "group/scrub border-input dark:bg-input/30 relative h-11 min-w-0 cursor-pointer touch-pan-y overflow-hidden rounded-md border bg-transparent outline-none select-none [-webkit-touch-callout:none]",
            "transition-[border-color,background-color,box-shadow] duration-150",
            "focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
            "data-pressed:bg-muted data-open:border-primary/60 data-scrubbing:border-primary/60 data-scrubbing:bg-primary/5",
            disabled && "pointer-events-none opacity-50",
          )}
        >
          {SLOTS.map((k) => {
            const n = target ? null : neighbour(shown, k, step, max);
            return (
              <span
                key={k}
                ref={(el) => {
                  slotsRef.current[k + REACH] = el;
                }}
                aria-hidden
                style={slotStyle(k, gap)}
                className={cn(
                  "pointer-events-none absolute top-1/2 left-1/2 text-base leading-none font-semibold whitespace-nowrap tabular-nums",
                  k === 0 && target && "text-muted-foreground font-normal",
                )}
              >
                {k === 0 && target ? target : n === null ? "" : fmt(n)}
              </span>
            );
          })}
        </div>
      </PopoverAnchor>
      <PopoverContent
        className="w-(--radix-popover-trigger-width) min-w-24 p-1"
        collisionPadding={8}
        onOpenAutoFocus={(e) => e.preventDefault()}
        onCloseAutoFocus={(e) => {
          e.preventDefault();
          if (openedByKey.current) boxRef.current?.focus();
        }}
        onInteractOutside={(e) => {
          // A tap on the box itself toggles the list (onPointerUp) — not this.
          if (boxRef.current?.contains(e.target as Node)) e.preventDefault();
        }}
      >
        <ValueList
          values={listValues(shown, step, max)}
          selected={shown}
          center={listCenter}
          label={label}
          onPick={pick}
        />
      </PopoverContent>
    </Popover>
  );
}

function closestIndex(values: number[], target: number) {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if (Math.abs(values[i] - target) < Math.abs(values[best] - target)) best = i;
  }
  return best;
}

/**
 * The dropdown: every value, opened scrolled so `center` sits in the middle.
 * Whole numbers read stronger than halves, and every 5 is bold, so it scans.
 * Keyboard: arrows / Page / Home / End move, Enter picks, digits jump ("62.5").
 */
function ValueList({
  values,
  selected,
  center,
  label,
  onPick,
}: {
  values: number[];
  selected: number;
  center: number;
  label: string;
  onPick: (value: number) => void;
}) {
  const listRef = React.useRef<HTMLDivElement>(null);
  const id = React.useId();
  const [start] = React.useState(() => closestIndex(values, center));
  const [active, setActive] = React.useState(start);
  const typed = React.useRef({ q: "", at: 0 });

  React.useLayoutEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const centre = () => {
      const row = list.children[start] as HTMLElement | undefined;
      if (row)
        list.scrollTop = row.offsetTop - list.clientHeight / 2 + row.offsetHeight / 2;
    };
    centre();
    // Again once the popover has been positioned and sized.
    const raf = window.requestAnimationFrame?.(centre);
    list.focus({ preventScroll: true });
    return () => {
      if (raf) window.cancelAnimationFrame(raf);
    };
  }, [start]);

  function moveTo(i: number) {
    const n = Math.max(0, Math.min(values.length - 1, i));
    setActive(n);
    (listRef.current?.children[n] as HTMLElement | undefined)?.scrollIntoView?.({
      block: "nearest",
    });
  }

  function onKeyDown(e: React.KeyboardEvent<HTMLDivElement>) {
    const moves: Record<string, number> = {
      ArrowDown: active + 1,
      ArrowUp: active - 1,
      PageDown: active + 8,
      PageUp: active - 8,
      Home: 0,
      End: values.length - 1,
    };
    if (e.key in moves) {
      e.preventDefault();
      moveTo(moves[e.key]);
    } else if (e.key === "Enter" || e.key === " ") {
      e.preventDefault();
      onPick(values[active]);
    } else if (/^[\d.]$/.test(e.key)) {
      const now = Date.now();
      const q = (now - typed.current.at < 900 ? typed.current.q : "") + e.key;
      typed.current = { q, at: now };
      const i = matchTypeahead(values, q);
      if (i !== -1) moveTo(i);
    }
  }

  return (
    <div
      ref={listRef}
      role="listbox"
      tabIndex={0}
      aria-label={label}
      aria-activedescendant={`${id}-${active}`}
      onKeyDown={onKeyDown}
      className="relative max-h-[min(15rem,var(--radix-popover-content-available-height,15rem))] overflow-y-auto overscroll-contain outline-none"
    >
      {values.map((v, i) => (
        <button
          key={v}
          id={`${id}-${i}`}
          type="button"
          role="option"
          tabIndex={-1}
          aria-selected={v === selected}
          onClick={() => onPick(v)}
          className={cn(
            "hover:bg-accent data-pressed:bg-accent flex h-10 w-full shrink-0 items-center justify-center rounded-md text-sm tabular-nums transition-colors duration-100",
            !Number.isInteger(v) && "text-muted-foreground",
            v % 5 === 0 && "font-semibold",
            i === active && "bg-accent/60",
            v === selected && "bg-primary/15 text-primary font-semibold",
          )}
        >
          {fmt(v)}
        </button>
      ))}
    </div>
  );
}
