import { describe, expect, it } from "vitest";
import {
  templateBox,
  withHabits,
  boxDose,
  boxFor,
  boxMismatches,
  boxShares,
  boxThrough,
  boxTotal,
  defaultBoxItems,
  inBox,
  regimenChangesIn,
  supersededDays,
  type PillBoxRecord,
} from "./pill-box";
import type { RegimenInput } from "./simulate";

const reg = (effectiveFrom: string, morning: number, noon: number, evening: number): RegimenInput => ({ effectiveFrom, morning, noon, evening });

// A new regimen (新配方) from 2027-01-01: A goes from 早1 晚1 to 早2 晚1, B stops, C starts.
const A = { id: 1, regimens: [reg("2026-12-01", 1, 0, 1), reg("2027-01-01", 2, 0, 1)] };
const B = { id: 2, regimens: [reg("2026-12-01", 0, 0, 1), reg("2027-01-01", 0, 0, 0)] };
const C = { id: 3, regimens: [reg("2027-01-01", 1, 0, 0)] };
const meds = [A, B, C];

// Filled 12-26 for ten days, 12-27 to 01-05, before the new regimen was known.
const OLD_RANGE = { preparedOn: "2026-12-26", startDate: "2026-12-27", endDate: "2027-01-05" };
const oldBox: PillBoxRecord = { id: 10, ...OLD_RANGE, items: defaultBoxItems(meds, OLD_RANGE, "first"), leftOut: [] };
// Refilled 12-31 for 01-01 to 01-05 with the new regimen.
const NEW_RANGE = { preparedOn: "2026-12-31", startDate: "2027-01-01", endDate: "2027-01-05" };
const newBox: PillBoxRecord = { id: 11, ...NEW_RANGE, items: defaultBoxItems(meds, NEW_RANGE, "daily"), leftOut: [] };
const both = [oldBox, newBox];

describe("defaultBoxItems", () => {
  it("fills every day with the first day's regimen ('first')", () => {
    expect(oldBox.items).toEqual([
      { medicationId: 1, fromDate: "2026-12-27", morning: 1, noon: 0, evening: 1 },
      { medicationId: 2, fromDate: "2026-12-27", morning: 0, noon: 0, evening: 1 },
    ]);
  });

  it("follows each day's regimen, an item per change ('daily'), from a medication's first dose on", () => {
    expect(defaultBoxItems(meds, OLD_RANGE, "daily")).toEqual([
      { medicationId: 1, fromDate: "2026-12-27", morning: 1, noon: 0, evening: 1 },
      { medicationId: 1, fromDate: "2027-01-01", morning: 2, noon: 0, evening: 1 },
      { medicationId: 2, fromDate: "2026-12-27", morning: 0, noon: 0, evening: 1 },
      { medicationId: 2, fromDate: "2027-01-01", morning: 0, noon: 0, evening: 0 },
      { medicationId: 3, fromDate: "2027-01-01", morning: 1, noon: 0, evening: 0 },
    ]);
    expect(newBox.items).toEqual([
      { medicationId: 1, fromDate: "2027-01-01", morning: 2, noon: 0, evening: 1 },
      { medicationId: 3, fromDate: "2027-01-01", morning: 1, noon: 0, evening: 0 },
    ]);
  });

  it("names the medications whose regimen changes after the box's first day", () => {
    expect(regimenChangesIn(meds, OLD_RANGE)).toEqual([
      { medicationId: 1, from: "2027-01-01" },
      { medicationId: 2, from: "2027-01-01" },
      { medicationId: 3, from: "2027-01-01" },
    ]);
    // A box beginning on the day of the change holds it whole: nothing to ask.
    expect(regimenChangesIn(meds, NEW_RANGE)).toEqual([]);
    expect(regimenChangesIn(meds, { ...OLD_RANGE, endDate: "2026-12-31" })).toEqual([]);
  });
});

describe("which box holds a day", () => {
  it("is the one filled last, once it has been filled", () => {
    expect(boxFor(both, "2027-01-02", "2026-12-30")?.id).toBe(10);
    expect(boxFor(both, "2027-01-02", "2026-12-31")?.id).toBe(11);
    expect(boxFor(both, "2026-12-31", "2026-12-31")?.id).toBe(10);
    expect(boxFor(both, "2027-01-06", "2026-12-31")).toBeNull();
  });

  it("takes the whole day over, medications missing from the later box included", () => {
    const box = boxFor(both, "2027-01-02", "2026-12-31")!;
    expect(boxDose(box, 2, "2027-01-02")).toBeNull();
    expect(boxDose(box, 1, "2027-01-02")).toEqual({ morning: 2, noon: 0, evening: 1 });
  });

  it("lists the days a later box took over", () => {
    expect(supersededDays(both, oldBox).map(({ start, end, by }) => [start, end, by.id])).toEqual([["2027-01-01", "2027-01-05", 11]]);
    expect(supersededDays(both, newBox)).toEqual([]);
  });

  it("adds up a box's pills per medication", () => {
    expect(boxTotal(oldBox, 1)).toBe(20);
    expect(boxTotal(newBox, 1)).toBe(15);
    expect(boxTotal(newBox, 2)).toBe(0);
  });
});

describe("inBox: what a count of the bottles leaves out", () => {
  it("counts the compartments after the moment, of the boxes filled by then", () => {
    // 12-28 after 早: that day's 晚 and eight more days of the old box.
    expect(inBox(both, 1, { date: "2026-12-28", slotsDone: 1 })).toEqual({ pills: 17, until: "2027-01-05" });
    expect(inBox(both, 2, { date: "2026-12-28", slotsDone: 1 })).toEqual({ pills: 9, until: "2027-01-05" });
    expect(inBox(both, 3, { date: "2026-12-28", slotsDone: 1 })).toEqual({ pills: 0, until: null });
  });

  it("reads 01-01 to 01-05 from the refilled box once it is filled", () => {
    // 12-31 before 早: 12-31 from the old box, then the new one.
    expect(inBox(both, 1, { date: "2026-12-31", slotsDone: 0 })).toEqual({ pills: 2 + 15, until: "2027-01-05" });
    expect(inBox(both, 2, { date: "2026-12-31", slotsDone: 0 })).toEqual({ pills: 1, until: "2026-12-31" });
    expect(inBox(both, 3, { date: "2026-12-31", slotsDone: 0 })).toEqual({ pills: 5, until: "2027-01-05" });
    // The day before, the old pills were still in 01-01 to 01-05.
    expect(inBox(both, 1, { date: "2026-12-30", slotsDone: 0 })).toEqual({ pills: 4 + 10, until: "2027-01-05" });
  });

  it("is empty after the last compartment, and before the box is filled", () => {
    expect(inBox(both, 1, { date: "2027-01-05", slotsDone: 3 }).pills).toBe(0);
    expect(inBox(both, 1, { date: "2026-12-25", slotsDone: 0 }).pills).toBe(0);
  });
});

describe("boxThrough", () => {
  it("is the last day filled without a gap from the next dose on", () => {
    expect(boxThrough(both, { date: "2026-12-31", slotsDone: 2 })).toBe("2027-01-05");
    expect(boxThrough(both, { date: "2027-01-04", slotsDone: 3 })).toBe("2027-01-05");
    expect(boxThrough(both, { date: "2027-01-05", slotsDone: 3 })).toBeNull();
    expect(boxThrough(both, { date: "2026-12-26", slotsDone: 3 })).toBe("2027-01-05");
    expect(boxThrough([], { date: "2026-12-31", slotsDone: 0 })).toBeNull();
  });
});

describe("boxMismatches: a box out of date", () => {
  it("finds what the new regimen changed in the old box", () => {
    expect(boxMismatches(both, meds, { date: "2026-12-30", slotsDone: 0 })).toEqual([
      { boxId: 10, medicationId: 1, start: "2027-01-01", end: "2027-01-05", boxed: { morning: 1, noon: 0, evening: 1 }, regimen: { morning: 2, noon: 0, evening: 1 } },
      { boxId: 10, medicationId: 2, start: "2027-01-01", end: "2027-01-05", boxed: { morning: 0, noon: 0, evening: 1 }, regimen: { morning: 0, noon: 0, evening: 0 } },
      { boxId: 10, medicationId: 3, start: "2027-01-01", end: "2027-01-05", boxed: null, regimen: { morning: 1, noon: 0, evening: 0 } },
    ]);
  });

  it("is gone once those days are refilled", () => {
    expect(boxMismatches(both, meds, { date: "2026-12-31", slotsDone: 0 })).toEqual([]);
  });

  it("leaves alone a medication kept out of the box on purpose", () => {
    const keptOut = { ...newBox, items: newBox.items.filter((i) => i.medicationId !== 3), leftOut: [3] };
    expect(boxMismatches([oldBox, keptOut], meds, { date: "2026-12-31", slotsDone: 0 })).toEqual([]);
    const forgotten = { ...keptOut, leftOut: [] };
    expect(boxMismatches([oldBox, forgotten], meds, { date: "2026-12-31", slotsDone: 0 }).map((x) => x.medicationId)).toEqual([3]);
  });

  it("skips hospital days and the doses of today already behind", () => {
    const found = boxMismatches([oldBox], [A], { date: "2027-01-01", slotsDone: 1 }, [{ start: "2027-01-03", end: "2027-01-03" }]);
    // 01-01 after 早: 中 and 晚 still match; 01-03 is in hospital.
    expect(found.map(({ start, end }) => [start, end])).toEqual([
      ["2027-01-02", "2027-01-02"],
      ["2027-01-04", "2027-01-05"],
    ]);
  });
});

describe("boxMismatches: doses put in on purpose", () => {
  // Filled 12-17 for 12-17 to 01-02 with only A's morning dose; B kept out without saying so.
  const partial: PillBoxRecord = {
    id: 20,
    preparedOn: "2026-12-17",
    startDate: "2026-12-17",
    endDate: "2027-01-02",
    items: [{ medicationId: 1, fromDate: "2026-12-17", morning: 1, noon: 0, evening: 0 }],
    leftOut: [],
  };

  it("are left alone while the regimen is older than the box, and flagged once a newer one starts", () => {
    expect(boxMismatches([partial], [A, B], { date: "2026-12-17", slotsDone: 0 })).toEqual([
      { boxId: 20, medicationId: 1, start: "2027-01-01", end: "2027-01-02", boxed: { morning: 1, noon: 0, evening: 0 }, regimen: { morning: 2, noon: 0, evening: 1 } },
    ]);
  });
});

describe("withHabits: a new box filled like the last one", () => {
  const last: PillBoxRecord = {
    id: 30,
    preparedOn: "2026-12-17",
    startDate: "2026-12-17",
    endDate: "2026-12-30",
    items: [{ medicationId: 1, fromDate: "2026-12-17", morning: 1, noon: 0, evening: 0 }],
    leftOut: [2],
  };
  const oneDay: PillBoxRecord = { ...last, id: 31, endDate: "2026-12-17", items: [], leftOut: [1, 2, 3] };

  it("is the box reaching furthest", () => {
    expect(templateBox([last, oneDay])?.id).toBe(30);
    expect(templateBox([])).toBeNull();
  });

  it("keeps out what it kept out and leaves empty the doses it left empty", () => {
    const items = defaultBoxItems(meds, { startDate: "2026-12-31", endDate: "2027-01-03" }, "daily");
    expect(withHabits(items, last, meds)).toEqual({
      items: [
        { medicationId: 1, fromDate: "2026-12-31", morning: 1, noon: 0, evening: 0 },
        { medicationId: 1, fromDate: "2027-01-01", morning: 2, noon: 0, evening: 0 },
        { medicationId: 3, fromDate: "2027-01-01", morning: 1, noon: 0, evening: 0 },
      ],
      leftOut: [2],
    });
    expect(withHabits(items, null, meds).items).toEqual(items);
  });

  it("brings in a dose the regimen did not have when the template was filled", () => {
    // D was 早1 only when the template was filled; from 12-31 it is 早1 晚1.
    const D = { id: 4, regimens: [reg("2026-12-01", 1, 0, 0), reg("2026-12-31", 1, 0, 1)] };
    const template: PillBoxRecord = { ...last, items: [{ medicationId: 4, fromDate: "2026-12-17", morning: 1, noon: 0, evening: 0 }], leftOut: [] };
    const items = defaultBoxItems([D], { startDate: "2026-12-31", endDate: "2027-01-03" }, "daily");
    expect(withHabits(items, template, [D]).items).toEqual([{ medicationId: 4, fromDate: "2026-12-31", morning: 1, noon: 0, evening: 1 }]);
  });
});

describe("boxShares", () => {
  it("splits the box over the packs in the order their pills are taken", () => {
    expect(boxShares(10, [4, 20])).toEqual([4, 6]);
    expect(boxShares(10, [0, 3])).toEqual([7, 3]);
    expect(boxShares(10, [3])).toEqual([10]);
    expect(boxShares(2.5, [1, 5])).toEqual([1, 1.5]);
    expect(boxShares(0, [4, 4])).toEqual([0, 0]);
  });
});
