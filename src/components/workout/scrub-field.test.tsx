import { act, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { ScrubField } from "./scrub-field";

// jsdom has no PointerEvent or ResizeObserver (the popover measures its anchor).
beforeAll(() => {
  class PE extends MouseEvent {
    pointerId: number;
    pointerType: string;
    constructor(
      type: string,
      init: MouseEventInit & { pointerId?: number; pointerType?: string } = {},
    ) {
      super(type, init);
      this.pointerId = init.pointerId ?? 1;
      this.pointerType = init.pointerType ?? "touch";
    }
  }
  vi.stubGlobal("PointerEvent", PE);
  vi.stubGlobal(
    "ResizeObserver",
    class {
      observe() {}
      unobserve() {}
      disconnect() {}
    },
  );
});
afterEach(() => vi.useRealTimers());

/** A pointer event at height `y` (and `x`), stamped at `t` ms. */
function ptr(el: Element, type: string, y: number, t: number, x = 50) {
  const e = new PointerEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: x,
    clientY: y,
  });
  Object.defineProperty(e, "timeStamp", { value: t });
  fireEvent(el, e);
}

function setup(props: Partial<React.ComponentProps<typeof ScrubField>> = {}) {
  const onPick = vi.fn();
  render(<ScrubField kind="weight" value={60} unit="KG" onPick={onPick} {...props} />);
  return { onPick, box: screen.getByRole("spinbutton") };
}

describe("ScrubField", () => {
  it("shows the value with its neighbours either side, and says what it is", () => {
    const { box } = setup();
    expect(box).toHaveTextContent(/^5959\.56060\.561$/); // a little wheel: 59 … 61
    expect(box).toHaveAttribute("aria-valuetext", "60 kg");
  });

  it("a tap opens every value, the current one selected; picking saves once", () => {
    const { box, onPick } = setup({ value: 51 });
    ptr(box, "pointerdown", 50, 0);
    ptr(box, "pointerup", 50, 60);
    const list = screen.getByRole("listbox");
    expect(screen.getAllByRole("option")).toHaveLength(601);
    expect(screen.getByRole("option", { selected: true })).toHaveTextContent("51");
    expect(list).toContainElement(screen.getByRole("option", { name: "55.5" }));
    fireEvent.click(screen.getByRole("option", { name: "52.5" }));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(52.5);
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("swiping up dials up 0.5 kg a notch — saved once, at the end", () => {
    const { box, onPick } = setup();
    ptr(box, "pointerdown", 100, 0);
    ptr(box, "pointermove", 90, 20); // past the slop: a swipe
    ptr(box, "pointermove", 30, 200); // 70px = 5 notches of 14px
    expect(box).toHaveAttribute("aria-valuenow", "62.5");
    expect(onPick).not.toHaveBeenCalled();
    ptr(box, "pointerup", 30, 400); // held still, so no glide
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(62.5);
    expect(screen.queryByRole("listbox")).toBeNull(); // a swipe isn't a tap
  });

  it("a flick glides on — but even a hard one only so far", () => {
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    const { box, onPick } = setup({ value: 100 });
    const t0 = performance.now();
    ptr(box, "pointerdown", 200, t0);
    ptr(box, "pointermove", 190, t0 + 2);
    ptr(box, "pointermove", 110, t0 + 4); // ~40 px/ms upward — far past any real thumb
    ptr(box, "pointerup", 110, t0 + 5);
    expect(onPick).not.toHaveBeenCalled(); // still gliding
    act(() => vi.advanceTimersByTime(3000));
    expect(onPick).toHaveBeenCalledTimes(1);
    const landed = onPick.mock.calls[0][0] as number;
    // 90px dragged = 6 notches (3 kg), plus at most ~18 notches (9 kg) of glide.
    expect(landed).toBeGreaterThan(104);
    expect(landed).toBeLessThanOrEqual(113);
  });

  it("swiping down dials down, and stops at 0", () => {
    const { box, onPick } = setup({ value: 1 });
    ptr(box, "pointerdown", 100, 0);
    ptr(box, "pointermove", 110, 20);
    ptr(box, "pointermove", 300, 300);
    ptr(box, "pointerup", 300, 500);
    expect(onPick).toHaveBeenCalledWith(0);
  });

  it("a mostly-sideways drag neither dials nor counts as a tap", () => {
    const { box, onPick } = setup();
    ptr(box, "pointerdown", 20, 0, 100);
    ptr(box, "pointermove", 24, 20, 140);
    ptr(box, "pointermove", 10, 40, 60);
    ptr(box, "pointerup", 10, 60, 60);
    expect(box).toHaveAttribute("aria-valuenow", "60");
    expect(onPick).not.toHaveBeenCalled();
    expect(screen.queryByRole("listbox")).toBeNull();
  });

  it("arrow keys nudge a notch and save once they stop", () => {
    vi.useFakeTimers();
    const { box, onPick } = setup();
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowUp" });
    fireEvent.keyDown(box, { key: "ArrowRight" });
    expect(box).toHaveAttribute("aria-valuenow", "61.5");
    expect(onPick).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(600));
    expect(onPick).toHaveBeenCalledTimes(1);
    expect(onPick).toHaveBeenCalledWith(61.5);
  });

  it("reps: a notch is one rep, and an empty set shows its target", () => {
    const { box, onPick } = setup({ kind: "reps", value: 0, placeholder: "8-12" });
    expect(box).toHaveTextContent(/^8-12$/); // the target alone, no wheel around it
    ptr(box, "pointerdown", 100, 0);
    ptr(box, "pointermove", 90, 20);
    ptr(box, "pointermove", 52, 200); // 48px up = 3 notches of 16px
    ptr(box, "pointerup", 52, 400);
    expect(onPick).toHaveBeenCalledWith(3);
  });

  it("does nothing while disabled", () => {
    const { box, onPick } = setup({ disabled: true });
    ptr(box, "pointerdown", 50, 0);
    ptr(box, "pointerup", 50, 60);
    fireEvent.keyDown(box, { key: "ArrowUp" });
    expect(screen.queryByRole("listbox")).toBeNull();
    expect(onPick).not.toHaveBeenCalled();
  });
});
