"use client";

import * as React from "react";
import { flushSync } from "react-dom";
import { useRouter } from "next/navigation";
import {
  Check,
  ChevronDown,
  ChevronsDown,
  ChevronUp,
  CloudOff,
  Link2,
  Play,
  Plus,
  RefreshCw,
  Repeat2,
  Square,
  Timer,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";

import {
  EQUIPMENT_LABELS,
  epley1RM,
  type ExerciseLink,
  formatDate,
  formatWeight,
  groupLinkedExercises,
  isWorkingSet,
  LINK_HINTS,
  LINK_LABELS,
  LINK_OPTION_LABELS,
  LINK_TRIGGER_LABELS,
  linkedGroupLabel,
  SET_CHOICES,
  type SetChoice,
  setChoiceOf,
  SET_TYPE_CODE,
  SET_TYPE_LABELS,
  type SetType,
  slotLabel,
  TO_FAILURE_MARK,
} from "@/lib/training";
import type { FullWorkout } from "@/lib/queries/workouts";
import { deleteWorkout, finishWorkout } from "@/lib/actions/workouts";
import { haptic, thud, tick } from "@/lib/haptics";
import { enterRowCls, exitCls, exitDelay } from "@/lib/motion";
import { useIsMobile } from "@/hooks/use-is-mobile";
import { outbox, useOutboxStatus } from "@/lib/offline-queue";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { AddSlotDialog } from "@/components/workout/add-slot-dialog";
import {
  ExercisePickerDialog,
  type PickerExercise,
} from "@/components/workout/exercise-picker-dialog";
import { getDefaultRest, restEvent } from "@/components/workout/rest-timer";
import { ScrubField } from "@/components/workout/scrub-field";
import type { ExercisePrev, PrevSet } from "@/lib/queries/history";

type WE = FullWorkout["exercises"][number];
type SetEntry = WE["sets"][number];
type PrevMap = Record<string, ExercisePrev>;

type PrevGroup = PrevSet & { count: number };

/** The equipment a card is set to — the same fallback its dropdown shows. */
const equipmentOf = (we: WE) => we.equipment ?? we.exercise?.equipment ?? "BARBELL";

/**
 * Last time to compare against: the latest session with the equipment now on
 * the card. If it's never been done that way, falls back to the latest session
 * with anything (`sameEquipment: false`) so there's still a reference — but
 * the weights on it are for different kit, and the recap says so.
 */
function lastTimeFor(we: WE, prev: PrevMap) {
  const p = we.exercise ? prev[we.exercise.id] : undefined;
  if (!p) return undefined;
  const equipment = equipmentOf(we);
  const same = p.byEquipment[equipment];
  return same
    ? { date: same.date, sets: same.sets, equipment, sameEquipment: true }
    : { date: p.date, sets: p.sets, equipment: p.equipment, sameEquipment: false };
}
type LastTime = NonNullable<ReturnType<typeof lastTimeFor>>;

/** Fold runs of identical sets into one "×N" group so the recap stays short. */
function groupPrevSets(sets: PrevSet[]): PrevGroup[] {
  const out: PrevGroup[] = [];
  for (const s of sets) {
    const last = out.at(-1);
    if (
      last &&
      last.weight === s.weight &&
      last.reps === s.reps &&
      last.seconds === s.seconds &&
      last.type === s.type &&
      last.toFailure === s.toFailure
    ) {
      last.count += 1;
    } else {
      out.push({ ...s, count: 1 });
    }
  }
  return out;
}

/**
 * A recap of the previous session's sets, on its own line above the set
 * table. Names the equipment used that time — an exercise like Shrug or Curl
 * can be logged under several (barbell, dumbbell, cable, machine…), so the
 * weight alone doesn't say which. Runs of identical sets fold into one "×N"
 * so it stays a glance; warm-ups carry a "W" (amber, matching the set-type
 * token), drop sets a "↓" (violet), and to-failure sets a "↯" (rose).
 */
function PrevLine({
  prev,
  unit,
  timed,
  current,
}: {
  prev: LastTime;
  unit: "KG" | "LB";
  timed: boolean;
  /** The equipment on the card right now. */
  current: string;
}) {
  const u = unit.toLowerCase();
  const groups = groupPrevSets(prev.sets);
  const shown = groups.slice(0, 8);
  const more = prev.sets.length - shown.reduce((n, g) => n + g.count, 0);
  return (
    <div className="bg-muted/40 flex flex-col gap-1.5 rounded-lg px-3 py-2.5">
      <span className="text-muted-foreground flex flex-wrap items-center gap-x-1.5 gap-y-1 text-[0.7rem] font-semibold tracking-wide uppercase">
        Last time · {formatDate(prev.date, { month: "short", day: "numeric" })} ·
        <span
          className={cn(
            "rounded px-1.5 py-0.5",
            prev.sameEquipment
              ? "bg-foreground/10 text-foreground"
              : "bg-amber-500/15 text-amber-700 dark:text-amber-400",
          )}
        >
          {EQUIPMENT_LABELS[prev.equipment] ?? prev.equipment}
        </span>
      </span>
      {!prev.sameEquipment ? (
        <p className="text-xs text-amber-700 dark:text-amber-400">
          First time with {EQUIPMENT_LABELS[current] ?? current} — these weights are from{" "}
          {EQUIPMENT_LABELS[prev.equipment] ?? prev.equipment}.
        </p>
      ) : null}
      <div className="flex flex-wrap gap-x-4 gap-y-1.5 text-sm tabular-nums">
        {shown.map((g, i) => (
          <span
            key={i}
            className={cn(
              "whitespace-nowrap",
              g.type === "WARMUP" && "text-amber-600 dark:text-amber-400",
              g.type === "DROP" && "text-violet-600 dark:text-violet-400",
              g.toFailure && "text-rose-600 dark:text-rose-400",
            )}
          >
            {g.type === "WARMUP" ? "W " : g.type === "DROP" ? "↓ " : ""}
            {timed ? `${g.seconds ?? 0}s` : `${g.weight}${u} × ${g.reps}`}
            {g.toFailure ? ` ${TO_FAILURE_MARK}` : ""}
            {g.count > 1 ? (
              <span className="text-muted-foreground"> ×{g.count}</span>
            ) : null}
          </span>
        ))}
        {more > 0 ? <span className="text-muted-foreground">+{more} more</span> : null}
      </div>
    </div>
  );
}

/**
 * `value`, but only once it has held true for `ms` — and false again at once.
 * For status that's only worth showing when something is actually slow.
 */
function useAfterDelay(value: boolean, ms: number) {
  const [shown, setShown] = React.useState(false);
  React.useEffect(() => {
    if (!value) return;
    const t = window.setTimeout(() => setShown(true), ms);
    return () => {
      window.clearTimeout(t);
      setShown(false);
    };
  }, [value, ms]);
  return value && shown;
}

/** One-line recap for a collapsed, finished exercise: "4 sets · 560 kg". */
function collapsedSummary(we: WE, unit: "KG" | "LB"): string {
  const timed = we.exercise?.isTimed ?? false;
  const working = we.sets.filter(isWorkingSet);
  const n = working.length;
  if (timed) {
    const secs = working.reduce((x, s) => x + (s.seconds ?? 0), 0);
    return `${n} ${n === 1 ? "hold" : "holds"} · ${secs}s`;
  }
  const vol = working.reduce((x, s) => x + s.reps * s.weight, 0);
  return `${n} ${n === 1 ? "set" : "sets"} · ${formatWeight(vol, unit)}`;
}

/**
 * An exercise only counts as done once **every** set it has — warm-ups
 * included — carries a rep count (or a hold time, if timed). An exercise with
 * no sets, or any blank set, stays open.
 */
function isExerciseDone(we: WE) {
  if (!we.exercise || we.sets.length === 0) return false;
  const timed = we.exercise.isTimed ?? false;
  return we.sets.every((s) => (timed ? (s.seconds ?? 0) > 0 : s.reps > 0));
}

// --- offline snapshot + optimistic set seeding ----------------------------

const SNAP_PREFIX = "progfrog:wsnap:";
const SNAP_TTL = 24 * 60 * 60 * 1000;

/**
 * Merge a restored snapshot with the fresh server data. The snapshot owns the
 * per-set logging (it may hold edits the server hasn't got yet), but the server
 * is authoritative for *which exercise fills a slot* — so an entry that lost its
 * `exercise` in the snapshot round-trip is re-linked from the server rather than
 * rendering as a blank "choose an exercise" slot.
 */
function reconcile(snap: WE[], server: WE[]): WE[] {
  const srv = new Map(server.map((e) => [e.id, e]));
  return snap.map((e) => {
    if (e.exercise?.name) return e; // snapshot entry is already displayable
    const s = srv.get(e.id);
    if (s?.exercise) {
      return {
        ...e,
        exerciseId: s.exerciseId,
        exercise: s.exercise,
        muscle: e.muscle ?? s.muscle,
        equipment: e.equipment ?? s.equipment,
      } as WE;
    }
    return e;
  });
}

function loadSnapshot(workoutId: string, fallback: WE[]): WE[] {
  if (typeof window === "undefined") return fallback;
  try {
    const raw = localStorage.getItem(SNAP_PREFIX + workoutId);
    if (!raw) return fallback;
    const snap = JSON.parse(raw) as { at: number; exercises: WE[] };
    // Only trust it while there's unsynced work (or we're offline) and it's fresh.
    const useful = outbox.pending() > 0 || !navigator.onLine;
    if (useful && Date.now() - snap.at < SNAP_TTL) {
      return reconcile(snap.exercises, fallback);
    }
  } catch {
    /* ignore corrupt snapshot */
  }
  return fallback;
}

function saveSnapshot(workoutId: string, exercises: WE[]) {
  try {
    localStorage.setItem(
      SNAP_PREFIX + workoutId,
      JSON.stringify({ at: Date.now(), exercises }),
    );
  } catch {
    /* quota / private mode */
  }
}

function clearSnapshot(workoutId: string) {
  try {
    localStorage.removeItem(SNAP_PREFIX + workoutId);
  } catch {
    /* ignore */
  }
}

let tmpSeq = 0;
const rand = () => Math.random().toString(36).slice(2, 8);
const tmpSetId = () => `local_s_${Date.now().toString(36)}_${tmpSeq++}_${rand()}`;
const tmpWeId = () => `local_e_${Date.now().toString(36)}_${tmpSeq++}_${rand()}`;

/** Build an optimistic WorkoutExercise for the logger's local state. */
function optimisticWE(
  id: string,
  order: number,
  opts: {
    exercise?: PickerExercise;
    muscle?: string | null;
  },
): WE {
  const ex = opts.exercise;
  return {
    id,
    workoutId: "",
    exerciseId: ex?.id ?? null,
    exercise: ex
      ? {
          id: ex.id,
          name: ex.name,
          equipment: ex.equipment,
          isTimed: ex.isTimed ?? false,
          muscle: ex.muscle ?? null,
        }
      : null,
    muscle: opts.muscle ?? ex?.muscle ?? null,
    targetSets: null,
    targetReps: null,
    order,
    equipment: ex?.equipment ?? null,
    linkToNext: null,
    notes: null,
    sets: [],
  } as unknown as WE;
}

/** What a fresh set should start at — matches the server's addSet() seeding. */
function seedSet(we: WE, type: SetType, prev: PrevMap): { weight: number; reps: number } {
  const last = we.sets.at(-1);
  // Skip a warm-up here — `prev.sets` now includes it (for the recap), but
  // seeding a fresh set from a warm-up's lighter load would be wrong.
  const lastTime = lastTimeFor(we, prev);
  const fromPrev = lastTime?.sets.find((s) => s.type !== "WARMUP");
  // Weight carries over only from the same equipment (see the server's addSet).
  const fromPrevWeight = lastTime?.sameEquipment ? fromPrev?.weight : undefined;
  let weight = last?.weight ?? fromPrevWeight ?? 0;
  const reps = last?.reps ?? fromPrev?.reps ?? 0;
  if (type === "DROP" && weight > 0) {
    weight = Math.max(0, Math.round(weight * 0.8 * 2) / 2);
  }
  return { weight, reps };
}

export function WorkoutLogger({
  workout,
  catalog,
  prev,
}: {
  workout: FullWorkout;
  catalog: PickerExercise[];
  prev: PrevMap;
}) {
  const router = useRouter();
  const { online, pending: syncPending } = useOutboxStatus();
  const slowSync = useAfterDelay(online && syncPending > 0, 1500);
  const [exercises, setExercises] = React.useState<WE[]>(() =>
    loadSnapshot(workout.id, workout.exercises),
  );
  const [busy, startTransition] = React.useTransition();
  const [confirmDiscard, setConfirmDiscard] = React.useState(false);
  // Which close is in flight, so only that button shows it's working.
  const [closingAs, setClosingAs] = React.useState<"finish" | "discard" | null>(null);
  // Id of the exercise just added — scroll it into view and flash it briefly.
  const [newWeId, setNewWeId] = React.useState<string | null>(null);
  // Set once the workout is being finished/discarded, so the debounced snapshot
  // save can't re-write the file we just cleared.
  const closing = React.useRef(false);
  const unit = workout.unit;

  /**
   * Apply `mutate`, then correct the scroll offset so `anchor` (the tapped
   * button) doesn't move. Without this, adding a set grows the card and pushes
   * the "Add set" / reps controls down out from under the user's finger.
   */
  function keepAnchored(anchor: HTMLElement | null | undefined, mutate: () => void) {
    if (!anchor) {
      mutate();
      return;
    }
    let scroller: HTMLElement | null = anchor.parentElement;
    while (scroller && scroller !== document.body) {
      const oy = getComputedStyle(scroller).overflowY;
      if (oy === "auto" || oy === "scroll") break;
      scroller = scroller.parentElement;
    }
    const before = anchor.getBoundingClientRect().top;
    flushSync(mutate);
    const after = anchor.getBoundingClientRect().top;
    if (scroller && after !== before) scroller.scrollTop += after - before;
  }

  React.useEffect(() => {
    if (!newWeId) return;
    const el = document.querySelector<HTMLElement>(`[data-we="${CSS.escape(newWeId)}"]`);
    el?.scrollIntoView({ behavior: "smooth", block: "center" });
    const t = setTimeout(() => setNewWeId(null), 1400);
    return () => clearTimeout(t);
  }, [newWeId]);

  // Persist local state so a reload (from the cached page, offline) keeps edits.
  React.useEffect(() => {
    const t = setTimeout(() => {
      if (!closing.current) saveSnapshot(workout.id, exercises);
    }, 600);
    return () => clearTimeout(t);
  }, [workout.id, exercises]);

  // When a queued create (set / exercise / custom exercise) syncs, swap its
  // temp id for the real one everywhere it appears in local state.
  React.useEffect(
    () =>
      outbox.onSwap((tempId, realId) =>
        setExercises((list) =>
          list.map((e) => ({
            ...e,
            id: e.id === tempId ? realId : e.id,
            exerciseId: e.exerciseId === tempId ? realId : e.exerciseId,
            exercise:
              e.exercise?.id === tempId ? { ...e.exercise, id: realId } : e.exercise,
            sets: e.sets.map((s) => (s.id === tempId ? { ...s, id: realId } : s)),
          })),
        ),
      ),
    [],
  );

  function patchExercise(id: string, patch: Partial<WE>) {
    setExercises((prev) => prev.map((e) => (e.id === id ? { ...e, ...patch } : e)));
  }
  function patchSet(weId: string, setId: string, patch: Partial<SetEntry>) {
    setExercises((prev) =>
      prev.map((e) =>
        e.id === weId
          ? {
              ...e,
              sets: e.sets.map((s) => (s.id === setId ? { ...s, ...patch } : s)),
            }
          : e,
      ),
    );
  }

  function handlePick(exerciseId: string, exercise?: PickerExercise) {
    thud();
    const tempId = tmpWeId();
    setExercises((list) => [...list, optimisticWE(tempId, list.length, { exercise })]);
    setNewWeId(tempId);
    outbox.addExercise(tempId, { workoutId: workout.id, exerciseId });
  }

  function handleAddSlot(slot: { muscle: string }) {
    thud();
    const tempId = tmpWeId();
    setExercises((list) => [
      ...list,
      optimisticWE(tempId, list.length, { muscle: slot.muscle }),
    ]);
    setNewWeId(tempId);
    outbox.addSlot(tempId, { workoutId: workout.id, muscle: slot.muscle });
  }

  function handleAssign(weId: string, exerciseId: string, exercise?: PickerExercise) {
    setExercises((list) =>
      list.map((e) =>
        e.id === weId
          ? {
              ...e,
              exerciseId,
              equipment: (exercise?.equipment ?? e.equipment) as WE["equipment"],
              muscle: e.muscle ?? exercise?.muscle ?? null,
              exercise: exercise
                ? ({
                    ...(e.exercise ?? {}),
                    id: exercise.id,
                    name: exercise.name,
                    equipment: exercise.equipment,
                    isTimed: exercise.isTimed ?? false,
                    muscle: exercise.muscle ?? null,
                  } as WE["exercise"])
                : e.exercise,
            }
          : e,
      ),
    );
    outbox.assignExercise({ workoutExerciseId: weId, exerciseId });
  }

  function handleRemoveExercise(weId: string) {
    setExercises((prev) => prev.filter((e) => e.id !== weId));
    outbox.removeWorkoutExercise(weId);
  }

  function handleAddSet(
    weId: string,
    opts?: { type?: SetType },
    anchor?: HTMLElement | null,
  ) {
    const we = exercises.find((e) => e.id === weId);
    if (!we) return;
    thud();
    const type = opts?.type ?? "NORMAL";
    const seed = seedSet(we, type, prev);
    const tempId = tmpSetId();
    const optimistic = {
      id: tempId,
      workoutExerciseId: weId,
      order: (we.sets.at(-1)?.order ?? -1) + 1,
      type,
      toFailure: false,
      targetReps: we.targetReps ?? null,
      reps: seed.reps,
      seconds: null,
      weight: seed.weight,
      rpe: null,
    } as SetEntry;
    keepAnchored(anchor, () =>
      setExercises((list) =>
        list.map((e) => (e.id === weId ? { ...e, sets: [...e.sets, optimistic] } : e)),
      ),
    );
    outbox.addSet(tempId, { workoutExerciseId: weId, type });
  }

  function handleMoveExercise(weId: string, dir: -1 | 1) {
    const i = exercises.findIndex((e) => e.id === weId);
    const j = i + dir;
    if (i < 0 || j < 0 || j >= exercises.length) return;
    const next = [...exercises];
    [next[i], next[j]] = [next[j], next[i]];
    setExercises(next);
    outbox.reorderWorkoutExercises({
      workoutId: workout.id,
      orderedIds: next.map((e) => e.id),
    });
  }

  function handleDeleteSet(weId: string, setId: string) {
    setExercises((prev) =>
      prev.map((e) =>
        e.id === weId ? { ...e, sets: e.sets.filter((s) => s.id !== setId) } : e,
      ),
    );
    outbox.deleteSet(setId);
  }

  // Autosave: apply locally (done by the caller), queue for the server. The queue
  // retries on its own, so no toast on a transient failure.
  function saveSet(setId: string, patch: Partial<SetEntry>) {
    outbox.updateSet({
      setId,
      type: patch.type ?? undefined,
      toFailure: patch.toFailure,
      reps: patch.reps,
      seconds: patch.seconds,
      weight: patch.weight,
    });
  }

  function saveExercise(
    weId: string,
    patch: { equipment?: string | null; linkToNext?: ExerciseLink | null },
  ) {
    outbox.updateWorkoutExercise({
      workoutExerciseId: weId,
      equipment: patch.equipment as never,
      linkToNext: patch.linkToNext,
    });
  }

  function handleFinish() {
    if (exercises.length === 0) {
      toast.error("Add at least one exercise first");
      return;
    }
    haptic([30, 60, 30]);
    closing.current = true;
    if (online && syncPending === 0) {
      clearSnapshot(workout.id);
      setClosingAs("finish");
      startTransition(() => finishWorkout(workout.id));
      return;
    }
    // Offline, or set writes still pending — queue the finish behind them.
    outbox.finishWorkout(workout.id);
    toast.success(
      online
        ? "Finishing up — syncing your sets…"
        : "Saved. It'll finish syncing when you're back online.",
    );
    clearSnapshot(workout.id);
    router.push("/dashboard");
  }

  function handleDiscard() {
    setConfirmDiscard(false);
    if (!online) {
      toast.error("Reconnect to discard this workout.");
      return;
    }
    closing.current = true;
    clearSnapshot(workout.id);
    thud();
    setClosingAs("discard");
    startTransition(() => deleteWorkout(workout.id));
  }

  const pending = busy;

  const groups = React.useMemo(() => groupLinkedExercises(exercises), [exercises]);
  const working = exercises.flatMap((e) => e.sets.filter(isWorkingSet));
  const totalSets = working.length;
  const totalVolume = working.reduce((x, s) => x + s.reps * s.weight, 0);
  const doneCount = exercises.filter(isExerciseDone).length;

  // A short buzz whenever another exercise crosses into "done".
  const prevDoneCount = React.useRef(doneCount);
  React.useEffect(() => {
    if (doneCount > prevDoneCount.current) haptic(18);
    prevDoneCount.current = doneCount;
  }, [doneCount]);

  return (
    <div className="flex flex-col gap-3 pb-14 sm:pb-0">
      {/* Offline is a real change of state, so it gets a line of its own.
          Routine syncing doesn't: every set edit queues a save, and a banner
          popping in above everything for the ~0.2s it takes shoved the whole
          page down 50px on each tap. A sync that's slow shows in the progress
          bar instead, where it can't move anything. */}
      {!online && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-amber-500/30 bg-amber-500/5 px-3 py-2 text-sm text-amber-600 dark:text-amber-400"
        >
          <CloudOff className="size-4 shrink-0" />
          <span>
            Offline — your sets are saved on this device and will sync when you reconnect.
          </span>
        </div>
      )}

      <div className="bg-muted/40 grid grid-cols-3 gap-2 rounded-xl border p-3 text-center">
        <SummaryStat label="Exercises" value={String(exercises.length)} />
        <SummaryStat label="Sets" value={String(totalSets)} />
        <SummaryStat
          label={`Weight lifted (${unit.toLowerCase()})`}
          value={Math.round(totalVolume).toLocaleString("en-US")}
        />
      </div>

      {exercises.length > 0 && (
        <div className="bg-background/85 sticky top-0 z-20 -mx-4 flex items-center gap-3 border-b px-4 py-2 backdrop-blur sm:-mx-6 sm:px-6 md:static md:mx-0 md:rounded-lg md:border md:px-3">
          <span className="text-sm font-medium tabular-nums">
            {doneCount} / {exercises.length} done
          </span>
          <div className="bg-muted h-1.5 flex-1 overflow-hidden rounded-full">
            <div
              className="bg-primary h-full rounded-full transition-all"
              style={{
                width: `${exercises.length ? (doneCount / exercises.length) * 100 : 0}%`,
              }}
            />
          </div>
          {slowSync ? (
            <span
              role="status"
              className="text-primary flex shrink-0 items-center gap-1 text-xs font-medium"
            >
              <RefreshCw className="size-3.5 animate-spin" /> Syncing
            </span>
          ) : null}
        </div>
      )}

      {exercises.length > 0 && (
        <p className="text-muted-foreground px-1 text-xs">
          Swipe a weight or reps box right to go up, left to go down, or tap it to pick.
          Tap a set number to tag it — <b>W</b> warm-up (not counted) · <b>D</b> drop ·{" "}
          <b>{TO_FAILURE_MARK}</b> to failure.
        </p>
      )}

      {exercises.length === 0 && (
        <p className="text-muted-foreground rounded-xl border border-dashed p-6 text-center text-sm">
          Nothing here yet — add an exercise or an open slot below.
        </p>
      )}

      {groups.map((group, gi) => {
        const cardProps = (we: WE) => ({
          we,
          index: exercises.findIndex((e) => e.id === we.id),
          total: exercises.length,
          unit,
          disabled: pending,
          flash: we.id === newWeId,
          catalog,
          prev,
          prevForExercise: lastTimeFor(we, prev),
          canMoveUp: exercises.findIndex((e) => e.id === we.id) > 0,
          canMoveDown: exercises.findIndex((e) => e.id === we.id) < exercises.length - 1,
          onMoveUp: () => handleMoveExercise(we.id, -1),
          onMoveDown: () => handleMoveExercise(we.id, 1),
          onRemove: () => handleRemoveExercise(we.id),
          onAddSet: (anchor: HTMLElement) => handleAddSet(we.id, undefined, anchor),
          onAddDropSet: (anchor: HTMLElement) =>
            handleAddSet(we.id, { type: "DROP" }, anchor),
          onDeleteSet: (setId: string) => handleDeleteSet(we.id, setId),
          onPatchSet: (setId: string, patch: Partial<SetEntry>) =>
            patchSet(we.id, setId, patch),
          onSaveSet: saveSet,
          onAssign: (exerciseId: string, exercise?: PickerExercise) =>
            handleAssign(we.id, exerciseId, exercise),
          onSetLink: (link: ExerciseLink | null) => {
            patchExercise(we.id, { linkToNext: link });
            saveExercise(we.id, { linkToNext: link });
          },
          onSetEquipment: (eq: string) => {
            patchExercise(we.id, { equipment: eq as WE["equipment"] });
            saveExercise(we.id, { equipment: eq });
          },
        });

        if (group.length === 1) {
          return <ExerciseCard key={group[0].id} {...cardProps(group[0])} />;
        }

        const accent = `var(--chart-${(gi % 5) + 1})`;
        return (
          <div
            key={group[0].id}
            className="bg-muted/20 flex flex-col gap-2 rounded-xl border border-l-4 p-2 sm:p-3"
            style={{ borderLeftColor: accent }}
          >
            <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 px-1">
              <Link2 className="size-4 shrink-0" style={{ color: accent }} />
              <span className="text-sm font-semibold">{linkedGroupLabel(group)}</span>
              <span className="text-muted-foreground text-xs">
                {group.length} exercises, no rest between them
              </span>
            </div>
            {group.map((we, k) => (
              <React.Fragment key={we.id}>
                <ExerciseCard {...cardProps(we)} inGroup />
                {k < group.length - 1 && we.linkToNext ? (
                  <LinkJoiner link={we.linkToNext} />
                ) : null}
              </React.Fragment>
            ))}
          </div>
        );
      })}

      <div className="flex flex-col gap-2 sm:flex-row">
        <ExercisePickerDialog
          catalog={catalog}
          history={prev}
          allowOfflineCreate
          onPick={handlePick}
          trigger={
            <Button variant="outline" className="w-full sm:flex-1" disabled={pending}>
              <Plus className="size-4" /> Add exercise
            </Button>
          }
        />
        <AddSlotDialog
          onAdd={handleAddSlot}
          trigger={
            <Button variant="outline" className="w-full sm:flex-1" disabled={pending}>
              <Plus className="size-4" /> Add slot
            </Button>
          }
        />
      </div>

      <div className="mt-2 flex flex-col items-center gap-1">
        <Button
          onClick={handleFinish}
          disabled={pending}
          pending={pending && closingAs === "finish"}
          size="lg"
          className="w-full sm:w-auto sm:self-stretch"
        >
          <Check className="size-4" /> Finish workout
        </Button>
        <Button
          variant="ghost"
          size="sm"
          onClick={() => setConfirmDiscard(true)}
          disabled={pending}
          pending={pending && closingAs === "discard"}
          className="text-muted-foreground hover:text-destructive"
        >
          Discard workout
        </Button>
      </div>

      <Dialog open={confirmDiscard} onOpenChange={setConfirmDiscard}>
        <DialogContent className="max-w-xs">
          <DialogHeader>
            <DialogTitle>Discard this workout?</DialogTitle>
            <DialogDescription>
              Everything logged in it will be deleted. This can&rsquo;t be undone.
            </DialogDescription>
          </DialogHeader>
          <DialogFooter className="flex-col sm:flex-row sm:justify-end">
            <DialogClose asChild>
              <Button className="sm:order-2">Keep logging</Button>
            </DialogClose>
            <Button
              variant="ghost"
              onClick={handleDiscard}
              disabled={pending}
              className="text-destructive hover:bg-destructive/10 hover:text-destructive sm:order-1"
            >
              <Trash2 className="size-4" /> Discard workout
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

function SummaryStat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col gap-0.5">
      <span className="font-heading text-lg font-semibold tabular-nums">{value}</span>
      <span className="text-muted-foreground text-[0.7rem] tracking-wide uppercase">
        {label}
      </span>
    </div>
  );
}

/** The labelled "no rest — go straight on" divider shown between linked cards. */
function LinkJoiner({ link }: { link: ExerciseLink }) {
  return (
    <div className="text-muted-foreground flex items-start gap-1.5 px-2 text-xs">
      <ChevronsDown className="mt-px size-3.5 shrink-0" />
      <span>
        <span className="text-foreground font-medium">{LINK_LABELS[link]}</span> —{" "}
        {LINK_HINTS[link]}
      </span>
    </div>
  );
}

function ExerciseCard({
  we,
  index,
  total,
  unit,
  disabled,
  flash = false,
  catalog,
  prev,
  prevForExercise,
  inGroup = false,
  canMoveUp,
  canMoveDown,
  onMoveUp,
  onMoveDown,
  onRemove,
  onAddSet,
  onAddDropSet,
  onDeleteSet,
  onPatchSet,
  onSaveSet,
  onAssign,
  onSetLink,
  onSetEquipment,
}: {
  we: WE;
  index: number;
  total: number;
  unit: "KG" | "LB";
  disabled: boolean;
  flash?: boolean;
  catalog: PickerExercise[];
  prev: PrevMap;
  prevForExercise?: LastTime;
  inGroup?: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  onMoveUp: () => void;
  onMoveDown: () => void;
  onRemove: () => void;
  onAddSet: (anchor: HTMLElement) => void;
  onAddDropSet: (anchor: HTMLElement) => void;
  onDeleteSet: (setId: string) => void;
  onPatchSet: (setId: string, patch: Partial<SetEntry>) => void;
  onSaveSet: (setId: string, patch: Partial<SetEntry>) => void;
  onAssign: (exerciseId: string, exercise?: PickerExercise) => void | Promise<void>;
  onSetLink: (link: ExerciseLink | null) => void;
  onSetEquipment: (equipment: string) => void;
}) {
  const timed = we.exercise?.isTimed ?? false;
  const best = we.sets.reduce((m, s) => Math.max(m, epley1RM(s.weight, s.reps)), 0);
  const unfilled = !we.exercise;
  const done = isExerciseDone(we);
  const target =
    we.targetSets || we.targetReps
      ? timed
        ? `Target: ${we.targetReps ?? "—"}${/\D/.test(we.targetReps ?? "") ? "" : "s"}${
            we.targetSets ? ` × ${we.targetSets}` : ""
          }`
        : `Target: ${we.targetSets ?? "—"} × ${we.targetReps ?? "—"}`
      : null;

  // Exercises already finished when the logger loaded start collapsed; ones you
  // complete during the session stay open until you collapse them by hand.
  const [collapsed, setCollapsed] = React.useState(done && !inGroup);
  // Removing plays a short fade-out before the card is actually dropped.
  const [leaving, setLeaving] = React.useState(false);
  function remove() {
    if (leaving) return;
    thud();
    setLeaving(true);
    window.setTimeout(onRemove, exitDelay());
  }

  if (collapsed && we.exercise) {
    return (
      <Card
        size="sm"
        data-we={we.id}
        className={cn(inGroup && "shadow-none", "opacity-80")}
      >
        <CardHeader>
          <button
            type="button"
            onClick={() => setCollapsed(false)}
            className="flex w-full items-center gap-2 text-left transition-opacity duration-150 data-pressed:opacity-60"
            aria-label={`Expand ${we.exercise.name}`}
          >
            <span className="bg-primary text-primary-foreground flex size-5 shrink-0 items-center justify-center rounded-full">
              <Check className="size-3" />
            </span>
            <span className="font-heading min-w-0 flex-1 truncate font-medium">
              {we.exercise.name}
            </span>
            <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
              {collapsedSummary(we, unit)}
            </span>
            <ChevronDown className="text-muted-foreground size-4 shrink-0" />
          </button>
        </CardHeader>
      </Card>
    );
  }

  return (
    <Card
      size="sm"
      data-we={we.id}
      className={cn(
        inGroup && "shadow-none",
        done && "opacity-80",
        flash &&
          !leaving &&
          "progfrog-flash motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-3 motion-safe:duration-300",
        leaving && exitCls,
      )}
    >
      <CardHeader className="gap-2">
        <div className="flex items-start justify-between gap-2">
          <div className="min-w-0">
            {done && we.exercise ? (
              <button
                type="button"
                onClick={() => setCollapsed(true)}
                className="flex items-center gap-2 text-left transition-opacity duration-150 data-pressed:opacity-60"
                aria-label={`Collapse ${we.exercise.name}`}
              >
                <span className="bg-primary text-primary-foreground flex size-5 shrink-0 items-center justify-center rounded-full">
                  <Check className="size-3" />
                </span>
                <span className="font-heading font-medium">{we.exercise.name}</span>
                <ChevronUp className="text-muted-foreground size-4 shrink-0" />
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="bg-muted text-muted-foreground flex size-5 shrink-0 items-center justify-center rounded-full text-[0.7rem] font-semibold tabular-nums">
                  {index + 1}
                </span>
                <span className="font-heading font-medium">
                  {we.exercise?.name ?? slotLabel(we.muscle)}
                </span>
              </div>
            )}
            <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs">
              {we.exercise && we.muscle ? (
                <Badge variant="secondary">{we.muscle}</Badge>
              ) : null}
              {timed ? <Badge variant="ghost">Timed</Badge> : null}
              {we.linkToNext ? (
                <Badge variant="outline">{LINK_LABELS[we.linkToNext]} → next</Badge>
              ) : null}
              {target ? <span className="text-muted-foreground">{target}</span> : null}
              <span className="text-muted-foreground tabular-nums">
                {index + 1}/{total}
              </span>
            </div>
          </div>
          <div className="flex shrink-0 items-start gap-0.5">
            {!inGroup && (canMoveUp || canMoveDown) ? (
              <div className="flex flex-col">
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={onMoveUp}
                  disabled={disabled || !canMoveUp}
                  aria-label="Move exercise up"
                >
                  <ChevronUp className="size-3.5" />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-xs"
                  onClick={onMoveDown}
                  disabled={disabled || !canMoveDown}
                  aria-label="Move exercise down"
                >
                  <ChevronDown className="size-3.5" />
                </Button>
              </div>
            ) : null}
            <Button
              variant="ghost"
              size="icon-sm"
              onClick={remove}
              disabled={disabled}
              aria-label="Remove"
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        </div>

        {unfilled ? (
          <ExercisePickerDialog
            catalog={catalog}
            history={prev}
            lockMuscle={we.muscle}
            title="Choose exercise"
            allowOfflineCreate
            onPick={onAssign}
            trigger={
              <Button variant="outline" size="sm" className="w-fit" disabled={disabled}>
                <Plus className="size-3.5" /> Choose exercise
              </Button>
            }
          />
        ) : (
          <div className="flex flex-wrap items-center gap-2">
            <Select value={we.equipment ?? "BARBELL"} onValueChange={onSetEquipment}>
              <SelectTrigger size="sm" className="min-w-28 flex-1 sm:flex-none">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {Object.entries(EQUIPMENT_LABELS).map(([v, label]) => (
                  <SelectItem key={v} value={v}>
                    {label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>

            <Select
              value={we.linkToNext ?? "none"}
              onValueChange={(v) => onSetLink(v === "none" ? null : (v as ExerciseLink))}
            >
              <SelectTrigger
                size="sm"
                className="min-w-32 flex-1 sm:flex-none"
                aria-label="What to do after this exercise"
              >
                <SelectValue aria-label={we.linkToNext ?? "none"}>
                  {LINK_TRIGGER_LABELS[we.linkToNext ?? "NONE"]}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="none">{LINK_OPTION_LABELS.NONE}</SelectItem>
                <SelectItem value="SUPERSET">{LINK_OPTION_LABELS.SUPERSET}</SelectItem>
                <SelectItem value="DROP_SET">{LINK_OPTION_LABELS.DROP_SET}</SelectItem>
              </SelectContent>
            </Select>

            <div className="flex gap-2">
              <Button
                variant="ghost"
                size="sm"
                disabled={disabled}
                onClick={() => window.dispatchEvent(restEvent(getDefaultRest()))}
              >
                <Timer className="size-3.5" /> Rest
              </Button>

              {we.muscle && (
                <ExercisePickerDialog
                  catalog={catalog}
                  history={prev}
                  lockMuscle={we.muscle}
                  title="Swap exercise"
                  allowOfflineCreate
                  onPick={onAssign}
                  trigger={
                    <Button
                      variant="ghost"
                      size="sm"
                      disabled={disabled}
                      aria-label="Swap exercise"
                    >
                      <Repeat2 className="size-3.5" /> Swap
                    </Button>
                  }
                />
              )}
            </div>
          </div>
        )}
      </CardHeader>

      {!unfilled && (
        <CardContent className="flex flex-col gap-1.5">
          {prevForExercise ? (
            <PrevLine
              prev={prevForExercise}
              unit={unit}
              timed={timed}
              current={equipmentOf(we)}
            />
          ) : null}
          {we.sets.length > 0 && (
            <div className="text-muted-foreground grid grid-cols-[2.5rem_1fr_1fr_1.5rem] items-center gap-x-4 px-1 text-xs font-medium">
              <span>Set</span>
              <span className="text-center">Weight ({unit.toLowerCase()})</span>
              <span className="text-center">{timed ? "Seconds" : "Reps"}</span>
              <span />
            </div>
          )}
          {/* Rows sit further apart than the rest of the card, so a tap meant
              for one box can't land on the next. */}
          {we.sets.length > 0 && (
            <div className="flex flex-col gap-2.5">
              {(() => {
                // A warm-up ("W") and a drop ("D") show a letter, not a number, so
                // they don't consume one — otherwise the next working set jumps from
                // e.g. 3 to 5. A to-failure set is still a NORMAL working set, so it
                // does keep its number (with a "↯" beside it).
                let n = 0;
                return we.sets.map((s) => {
                  const number = s.type === "NORMAL" ? (n += 1) : null;
                  return (
                    <SetRow
                      key={s.id}
                      set={s}
                      number={number}
                      unit={unit}
                      defaultReps={we.targetReps}
                      timed={timed}
                      disabled={disabled}
                      // Only a just-added set still has its local id — rows that
                      // loaded with the page (or swapped to a real id) don't replay.
                      enter={s.id.startsWith("local_s_")}
                      onPatch={(patch) => onPatchSet(s.id, patch)}
                      onSave={(patch) => onSaveSet(s.id, patch)}
                      onDelete={() => onDeleteSet(s.id)}
                    />
                  );
                });
              })()}
            </div>
          )}
          <div className="mt-1 flex items-center gap-1">
            <Button
              variant="ghost"
              size="sm"
              onClick={(e) => onAddSet(e.currentTarget)}
              disabled={disabled}
            >
              <Plus className="size-3.5" /> Add set
            </Button>
            {!timed ? (
              <Button
                variant="ghost"
                size="sm"
                onClick={(e) => onAddDropSet(e.currentTarget)}
                disabled={disabled}
                title="Adds a set marked as a drop — lower the weight and rep out again with no rest"
              >
                <ChevronsDown className="size-3.5" /> Add drop set
              </Button>
            ) : null}
          </div>
          {!timed && (
            // Fixed height even when empty, so filling in a set doesn't reflow
            // the card and nudge the page.
            <span className="text-muted-foreground h-4 text-xs leading-4">
              {best > 0 ? `Est. 1-rep max ${formatWeight(best, unit)}` : ""}
            </span>
          )}
        </CardContent>
      )}
    </Card>
  );
}

function setTone(s: { type: SetType; toFailure: boolean }): string {
  if (s.type === "WARMUP") return "text-amber-600 dark:text-amber-400";
  if (s.type === "DROP") return "text-violet-600 dark:text-violet-400";
  if (s.toFailure) return "text-rose-600 dark:text-rose-400";
  return "text-muted-foreground";
}

/**
 * The compact set-type control. A radix Select on desktop; on phones a native
 * `<select>` (kept invisible over the coloured token) so the OS picker opens
 * full-width instead of a cramped menu in the corner.
 */
function SetTypeField({
  value,
  token,
  tone,
  label,
  onChange,
}: {
  value: SetChoice;
  token: React.ReactNode;
  tone: string;
  label: string;
  onChange: (key: SetChoice) => void;
}) {
  const isMobile = useIsMobile();

  if (isMobile) {
    return (
      <div className={cn("relative h-11 w-full", tone)}>
        {/* The invisible native select takes the tap; the chip after it
            mirrors its pressed state. */}
        <select
          value={value}
          aria-label={label}
          onChange={(e) => onChange(e.target.value as SetChoice)}
          className="peer absolute inset-0 z-10 h-full w-full cursor-pointer opacity-0"
        >
          {SET_CHOICES.map((c) => (
            <option key={c.key} value={c.key}>
              {c.label}
            </option>
          ))}
        </select>
        <div
          aria-hidden
          className="border-input bg-muted/40 peer-data-pressed:bg-muted pointer-events-none flex h-full w-full items-center justify-center gap-0.5 rounded-md border px-1 text-sm font-semibold tabular-nums shadow-xs transition-[scale,background-color] duration-150 ease-out peer-data-pressed:scale-95 peer-data-pressed:duration-0"
        >
          {token}
          <ChevronDown className="size-3 opacity-40" />
        </div>
      </div>
    );
  }

  return (
    <Select value={value} onValueChange={(v) => onChange(v as SetChoice)}>
      <SelectTrigger
        size="sm"
        aria-label={label}
        className={cn(
          "bg-muted/40 h-11 w-full justify-center gap-0.5 px-1.5 font-semibold tabular-nums",
          tone,
        )}
      >
        {token}
      </SelectTrigger>
      <SelectContent>
        {SET_CHOICES.map((c) => (
          <SelectItem key={c.key} value={c.key}>
            {c.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Memoised so editing one set doesn't reconcile the other ~50 rows (each of
 * which mounts a radix Select + two dials). The callbacks change identity
 * every parent render but only ever call functional-updater setState / the
 * module-level outbox, so ignoring their identity in the comparison is safe.
 */
const SetRow = React.memo(SetRowImpl, (a, b) => {
  return (
    a.set === b.set &&
    a.number === b.number &&
    a.unit === b.unit &&
    a.defaultReps === b.defaultReps &&
    a.timed === b.timed &&
    a.disabled === b.disabled &&
    a.enter === b.enter
  );
});

function SetRowImpl({
  set,
  number,
  unit,
  defaultReps,
  timed,
  disabled,
  enter,
  onPatch,
  onSave,
  onDelete,
}: {
  set: SetEntry;
  number: number | null;
  unit: "KG" | "LB";
  defaultReps: string | null;
  timed: boolean;
  disabled: boolean;
  /** Just added — fades in rather than popping in. */
  enter: boolean;
  onPatch: (patch: Partial<SetEntry>) => void;
  onSave: (patch: Partial<SetEntry>) => void;
  onDelete: () => void;
}) {
  const pending = React.useRef<Partial<SetEntry>>({});
  const timer = React.useRef<number | undefined>(undefined);
  // Deleting plays a short fade-out before the row is actually removed.
  const [leaving, setLeaving] = React.useState(false);
  function remove() {
    if (leaving) return;
    thud();
    setLeaving(true);
    window.setTimeout(onDelete, exitDelay());
  }

  // Only touch shared state once typing settles — so the volume / est-max /
  // progress readouts don't jitter on every keystroke.
  const flush = React.useCallback(() => {
    if (timer.current) {
      window.clearTimeout(timer.current);
      timer.current = undefined;
    }
    if (Object.keys(pending.current).length) {
      const patch = { ...pending.current };
      pending.current = {};
      onPatch(patch);
      onSave(patch);
    }
  }, [onPatch, onSave]);

  // Save anything pending if the row unmounts (e.g. you navigate away mid-type).
  const flushRef = React.useRef(flush);
  React.useEffect(() => {
    flushRef.current = flush;
  });
  React.useEffect(() => () => flushRef.current(), []);

  function change(patch: Partial<SetEntry>) {
    pending.current = { ...pending.current, ...patch };
    if (timer.current) window.clearTimeout(timer.current);
    timer.current = window.setTimeout(flush, 450);
  }

  /** A single committed value (the end of a swipe, or a pick) — save right away. */
  function commit(patch: Partial<SetEntry>) {
    onPatch(patch);
    onSave(patch);
  }

  const token =
    set.type !== "NORMAL" ? (
      SET_TYPE_CODE[set.type]
    ) : set.toFailure ? (
      <span className="inline-flex items-baseline">
        {number ?? "•"}
        <span className="text-[0.7em] leading-none">{TO_FAILURE_MARK}</span>
      </span>
    ) : (
      (number ?? "•")
    );

  return (
    <div
      className={cn(
        "grid grid-cols-[2.5rem_1fr_1fr_1.5rem] items-center gap-x-4",
        enter && !leaving && enterRowCls,
        leaving && exitCls,
      )}
    >
      <SetTypeField
        value={setChoiceOf(set)}
        token={token}
        tone={setTone(set)}
        label={
          set.type === "NORMAL" && set.toFailure
            ? "Set type — Normal set, to failure"
            : `Set type — ${SET_TYPE_LABELS[set.type]}`
        }
        onChange={(key) => {
          const c = SET_CHOICES.find((x) => x.key === key)!;
          const patch = { type: c.type, toFailure: c.toFailure };
          tick();
          onPatch(patch);
          onSave(patch);
        }}
      />
      <ScrubField
        kind="weight"
        value={set.weight}
        unit={unit}
        disabled={disabled}
        onPick={(w) => commit({ weight: w })}
      />
      {timed ? (
        <TimedInput
          seconds={set.seconds ?? 0}
          disabled={disabled}
          onChange={(seconds) => change({ seconds })}
          onFlush={flush}
        />
      ) : (
        <ScrubField
          kind="reps"
          value={set.reps}
          unit={unit}
          disabled={disabled}
          placeholder={set.targetReps ?? defaultReps ?? ""}
          onPick={(r) => commit({ reps: r })}
        />
      )}
      <Button
        variant="ghost"
        size="icon-xs"
        className="text-muted-foreground/85 justify-self-center"
        onClick={remove}
        disabled={disabled}
        aria-label="Delete set"
      >
        <Trash2 className="size-3.5" />
      </Button>
    </div>
  );
}

/** Seconds field with a built-in count-up stopwatch. */
function TimedInput({
  seconds,
  disabled,
  onChange,
  onFlush,
}: {
  seconds: number;
  disabled: boolean;
  onChange: (seconds: number) => void;
  onFlush: () => void;
}) {
  const [running, setRunning] = React.useState(false);
  const [elapsed, setElapsed] = React.useState(seconds);
  const startedAt = React.useRef(0);

  React.useEffect(() => {
    if (!running) return;
    startedAt.current = Date.now() - elapsed * 1000;
    const id = window.setInterval(() => {
      setElapsed(Math.round((Date.now() - startedAt.current) / 1000));
    }, 250);
    return () => window.clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running]);

  function toggle() {
    if (running) {
      setRunning(false);
      onChange(elapsed);
      onFlush();
    } else {
      setRunning(true);
    }
  }

  return (
    <div className="flex items-stretch gap-1">
      <Input
        type="number"
        inputMode="numeric"
        min="0"
        value={running ? elapsed : seconds || ""}
        disabled={disabled || running}
        className="h-11 min-w-0 flex-1 text-center tabular-nums"
        onChange={(e) => {
          const v = Number(e.target.value) || 0;
          setElapsed(v);
          onChange(v);
        }}
        onBlur={onFlush}
      />
      <Button
        type="button"
        variant={running ? "default" : "outline"}
        size="icon"
        className="h-11 w-9 shrink-0"
        onClick={toggle}
        disabled={disabled}
        aria-label={running ? "Stop" : "Start hold"}
      >
        {running ? <Square className="size-3.5" /> : <Play className="size-3.5" />}
      </Button>
    </div>
  );
}
