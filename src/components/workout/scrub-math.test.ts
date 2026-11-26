import { describe, expect, it } from "vitest";

import {
  fmt,
  listValues,
  matchTypeahead,
  maxFor,
  neighbour,
  notchRange,
  stepFor,
  stepFrom,
  targetStart,
} from "./scrub-math";

describe("stepFor / maxFor", () => {
  it("steps 0.5 kg, 1 lb, 1 rep", () => {
    expect(stepFor("weight", "KG")).toBe(0.5);
    expect(stepFor("weight", "LB")).toBe(1);
    expect(stepFor("reps", "KG")).toBe(1);
  });
  it("goes up to 300 kg / 660 lb / 100 reps", () => {
    expect([
      maxFor("weight", "KG"),
      maxFor("weight", "LB"),
      maxFor("reps", "KG"),
    ]).toEqual([300, 660, 100]);
  });
});

describe("stepFrom", () => {
  it("moves whole notches from a value on the grid", () => {
    expect(stepFrom(60, 1, 0.5, 300)).toBe(60.5);
    expect(stepFrom(60, -3, 0.5, 300)).toBe(58.5);
    expect(stepFrom(60, 0, 0.5, 300)).toBe(60);
  });
  it("lands an off-grid value on the grid with the first notch", () => {
    expect(stepFrom(33.75, 1, 0.5, 300)).toBe(34);
    expect(stepFrom(33.75, -1, 0.5, 300)).toBe(33.5);
    expect(stepFrom(33.75, 2, 0.5, 300)).toBe(34.5);
  });
  it("stops at 0 and at the top", () => {
    expect(stepFrom(1, -5, 0.5, 300)).toBe(0);
    expect(stepFrom(299.5, 4, 0.5, 300)).toBe(300);
  });
  it("doesn't accumulate float noise", () => {
    expect(stepFrom(0.1, 3, 0.5, 300)).toBe(1.5);
  });
});

describe("notchRange / neighbour", () => {
  it("counts the notches to 0 and to the top", () => {
    expect(notchRange(60, 0.5, 300)).toEqual([-120, 480]);
    expect(notchRange(0, 1, 100)).toEqual([0, 100]);
    // Off the grid, the first notch either way only reaches it.
    expect(notchRange(33.75, 0.5, 300)).toEqual([-68, 533]);
    expect(stepFrom(33.75, -68, 0.5, 300)).toBe(0);
    expect(stepFrom(33.75, 533, 0.5, 300)).toBe(300);
    expect(stepFrom(33.75, 532, 0.5, 300)).toBe(299.5);
  });
  it("gives the wheel's numbers either side, and nothing past an end", () => {
    expect([-2, -1, 0, 1, 2].map((k) => neighbour(60, k, 0.5, 300))).toEqual([
      59, 59.5, 60, 60.5, 61,
    ]);
    expect([-2, -1, 0, 1, 2].map((k) => neighbour(0.5, k, 0.5, 300))).toEqual([
      null,
      0,
      0.5,
      1,
      1.5,
    ]);
    expect(neighbour(100, 1, 1, 100)).toBeNull();
  });
});

describe("listValues", () => {
  it("is every 0.5 kg from 0 to 300 — 51, 52 and 55.5 included", () => {
    const v = listValues(60, 0.5, 300);
    expect(v).toHaveLength(601);
    expect(v.slice(0, 3)).toEqual([0, 0.5, 1]);
    expect(v.at(-1)).toBe(300);
    expect(v).toEqual(expect.arrayContaining([51, 52, 55.5, 137.5]));
  });
  it("slots in a value that's off the grid, or past the top", () => {
    expect(listValues(33.75, 0.5, 300)).toContain(33.75);
    expect(listValues(320, 0.5, 300).at(-1)).toBe(320);
    expect(listValues(60, 0.5, 300).filter((x) => x === 60)).toHaveLength(1);
  });
});

describe("fmt / targetStart / matchTypeahead", () => {
  it("formats without trailing zeros or float noise", () => {
    expect([fmt(60), fmt(62.5), fmt(0.1 + 0.2)]).toEqual(["60", "62.5", "0.3"]);
  });
  it("reads the start of a rep target", () => {
    expect(targetStart("8-12")).toBe(8);
    expect(targetStart("10")).toBe(10);
    expect(targetStart("")).toBeNull();
    expect(targetStart(null)).toBeNull();
  });
  it("finds the typed value, exact before prefix", () => {
    const v = listValues(0, 0.5, 300);
    expect(v[matchTypeahead(v, "6")]).toBe(6);
    expect(v[matchTypeahead(v, "62")]).toBe(62);
    expect(v[matchTypeahead(v, "62.")]).toBe(62.5);
    expect(v[matchTypeahead(v, "137.5")]).toBe(137.5);
    expect(matchTypeahead(v, "9999")).toBe(-1);
  });
});
