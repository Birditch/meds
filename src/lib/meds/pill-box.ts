/**
 * 配药 / 药盒: the doses of some days sorted ahead into a pill box.
 *
 * The pills in the box are still at home and part of the stock, so the projection does not change
 * when a box is filled. What the box changes is what a stock count sees: counting the bottles
 * leaves out the pills already in the box, which `inBox` gives back. A box filled later takes over
 * the days it covers from an earlier one, whatever medications it has: those compartments were
 * emptied (the old pills back into the bottles, still in the stock) and refilled. A box no longer
 * matching the regimen of a day ahead is out of date (`boxMismatches`).
 *
 * Pure, like the simulation: shared by the server and the browser.
 */

import { addDays, fromDayNum, toDayNum, type ISODate } from "./dates";
import { SLOTS, dailyTotal, regimenAt, type DateRange, type Dose, type Moment, type RegimenInput } from "./simulate";

/** One medication's doses in a box, from `fromDate` until its next item or the box's last day. */
export interface PillBoxItem extends Dose {
  medicationId: number;
  fromDate: ISODate;
}

export interface PillBoxRecord {
  id: number;
  /** The day the box was filled. */
  preparedOn: ISODate;
  /** The days it holds, both included. */
  startDate: ISODate;
  endDate: ISODate;
  items: PillBoxItem[];
  /** Medications being taken then that were kept out of the box on purpose. */
  leftOut: number[];
}

const toHalves = (n: number) => Math.round(n * 2);
const ZERO: Dose = { morning: 0, noon: 0, evening: 0 };
const doseOf = (d: Dose): Dose => ({ morning: d.morning, noon: d.noon, evening: d.evening });
export const sameDose = (a: Dose, b: Dose) => a.morning === b.morning && a.noon === b.noon && a.evening === b.evening;

/** The later filled of two boxes (the same day: the one entered later). */
const later = (a: PillBoxRecord, b: PillBoxRecord) => (b.preparedOn > a.preparedOn || (b.preparedOn === a.preparedOn && b.id > a.id) ? b : a);

/**
 * The box whose compartment holds `date`, as things stood on `asOf`: of the boxes filled by then
 * that cover the day, the last filled.
 */
export function boxFor(boxes: readonly PillBoxRecord[], date: ISODate, asOf: ISODate): PillBoxRecord | null {
  let best: PillBoxRecord | null = null;
  for (const b of boxes) {
    if (b.preparedOn > asOf || date < b.startDate || date > b.endDate) continue;
    best = best ? later(best, b) : b;
  }
  return best;
}

/** A medication's doses in a box on `date`; null when the box has none of it. */
export function boxDose(box: PillBoxRecord, medicationId: number, date: ISODate): Dose | null {
  if (date < box.startDate || date > box.endDate) return null;
  let best: PillBoxItem | null = null;
  for (const it of box.items) {
    if (it.medicationId !== medicationId || it.fromDate > date) continue;
    if (!best || it.fromDate > best.fromDate) best = it;
  }
  return best && doseOf(best);
}

/** Each day of `[from, to]` (day numbers), with the slots of it that are after `at`. */
function* slotsAfter(at: Moment, to: number): Generator<{ date: ISODate; slots: number[] }> {
  const first = toDayNum(at.date);
  for (let day = first; day <= to; day++) {
    const done = day === first ? at.slotsDone : 0;
    if (done >= SLOTS.length) continue;
    yield { date: fromDayNum(day), slots: SLOTS.map((_, i) => i).filter((i) => i >= done) };
  }
}

export interface InBox {
  /** Pills of the medication in the box right after `at`. */
  pills: number;
  /** The last day they are for; null when there are none. */
  until: ISODate | null;
}

/**
 * The pills of a medication in the box at moment `at`: the doses of its compartments for the
 * slots after `at`, in the boxes filled by that day. Compartments before `at` count as emptied:
 * eaten, or (a hospital day, a missed dose) put back into the bottles.
 */
export function inBox(boxes: readonly PillBoxRecord[], medicationId: number, at: Moment): InBox {
  const filled = boxes.filter((b) => b.preparedOn <= at.date && b.endDate >= at.date);
  if (filled.length === 0) return { pills: 0, until: null };
  const last = Math.max(...filled.map((b) => toDayNum(b.endDate)));
  let halves = 0;
  let until: ISODate | null = null;
  for (const { date, slots } of slotsAfter(at, last)) {
    const box = boxFor(filled, date, at.date);
    const dose = box && boxDose(box, medicationId, date);
    if (!dose) continue;
    for (const i of slots) {
      const h = toHalves(dose[SLOTS[i]]);
      if (h > 0) {
        halves += h;
        until = date;
      }
    }
  }
  return { pills: halves / 2, until };
}

/**
 * How far the box goes from `now`: the last day of the run of filled days that starts with the
 * next dose (today, or tomorrow once today's evening is behind). null when that day is not filled.
 */
export function boxThrough(boxes: readonly PillBoxRecord[], now: Moment): ISODate | null {
  let date = now.slotsDone >= SLOTS.length ? addDays(now.date, 1) : now.date;
  let through: ISODate | null = null;
  while (boxFor(boxes, date, now.date)) {
    through = date;
    date = addDays(date, 1);
  }
  return through;
}

/** Days of a box ahead whose compartments do not hold what a medication's regimen now says. */
export interface BoxMismatch {
  boxId: number;
  medicationId: number;
  start: ISODate;
  end: ISODate;
  /** What the box holds of it; null: none (a regimen from after the box was filled). */
  boxed: Dose | null;
  /** The regimen of those days. */
  regimen: Dose;
}

/**
 * Where the box is out of date, from `now` on: a medication in it whose regimen is not what was
 * sorted (过时: the regimen changed after the box was filled), or one being taken those days that
 * is not in it and was not left out on purpose. Hospital days are left alone (nothing is taken
 * from the box then); today only counts the doses still to come. Runs of days with the same
 * difference are one entry, in date order.
 */
export function boxMismatches(
  boxes: readonly PillBoxRecord[],
  medications: readonly { id: number; regimens: readonly RegimenInput[] }[],
  now: Moment,
  pauses: readonly DateRange[] = [],
): BoxMismatch[] {
  const live = boxes.filter((b) => b.preparedOn <= now.date && b.endDate >= now.date);
  if (live.length === 0) return [];
  const last = Math.max(...live.map((b) => toDayNum(b.endDate)));
  const out: BoxMismatch[] = [];
  const open = new Map<number, BoxMismatch>();
  for (const { date, slots } of slotsAfter(now, last)) {
    const box = boxFor(live, date, now.date);
    const paused = pauses.some((p) => date >= p.start && date <= p.end);
    for (const m of medications) {
      let found: BoxMismatch | null = null;
      if (box && !paused) {
        const boxed = boxDose(box, m.id, date);
        const regimen = doseOf(regimenAt(m.regimens, date) ?? ZERO);
        const differs = slots.some((i) => toHalves((boxed ?? ZERO)[SLOTS[i]]) !== toHalves(regimen[SLOTS[i]]));
        if (differs && (boxed || !box.leftOut.includes(m.id))) {
          found = { boxId: box.id, medicationId: m.id, start: date, end: date, boxed, regimen };
        }
      }
      const run = open.get(m.id);
      const extends_ =
        run &&
        found &&
        run.boxId === found.boxId &&
        toDayNum(run.end) + 1 === toDayNum(date) &&
        sameDose(run.regimen, found.regimen) &&
        (run.boxed && found.boxed ? sameDose(run.boxed, found.boxed) : run.boxed === found.boxed);
      if (extends_) {
        run.end = date;
      } else {
        open.delete(m.id);
        if (found) {
          out.push(found);
          open.set(m.id, found);
        }
      }
    }
  }
  return out.sort((a, b) => (a.start < b.start ? -1 : a.start > b.start ? 1 : a.medicationId - b.medicationId));
}

/** How the doses of a new box are filled in: each day's own regimen, or the regimen of the day it is filled for every day. */
export type BoxBasis = "daily" | "prepared";

/**
 * The doses a box for `[startDate, endDate]` filled on `preparedOn` gets to begin with, per
 * medication (only those with something to take): each day's regimen, one item per change
 * ("daily"), or the regimen on `preparedOn` for every day ("prepared", a box filled before a
 * new regimen was known).
 */
export function defaultBoxItems(
  medications: readonly { id: number; regimens: readonly RegimenInput[] }[],
  range: { preparedOn: ISODate; startDate: ISODate; endDate: ISODate },
  basis: BoxBasis,
): PillBoxItem[] {
  const items: PillBoxItem[] = [];
  for (const m of medications) {
    const own: PillBoxItem[] = [];
    // Nothing before its first dose: days before a medication's first item hold none of it.
    const push = (fromDate: ISODate, d: Dose) => {
      const prev = own[own.length - 1];
      if (prev ? !sameDose(prev, d) : dailyTotal(d) > 0) own.push({ medicationId: m.id, fromDate, ...doseOf(d) });
    };
    if (basis === "prepared") {
      push(range.startDate, regimenAt(m.regimens, range.preparedOn) ?? ZERO);
    } else {
      push(range.startDate, regimenAt(m.regimens, range.startDate) ?? ZERO);
      const changes = m.regimens
        .filter((r) => r.effectiveFrom > range.startDate && r.effectiveFrom <= range.endDate)
        .sort((a, b) => (a.effectiveFrom < b.effectiveFrom ? -1 : 1));
      for (const r of changes) push(r.effectiveFrom, r);
    }
    items.push(...own);
  }
  return items;
}

/**
 * Medications whose regimen changes after the day a box is filled and on or before its last day:
 * a box filled before the change may still hold the old doses ("prepared" basis).
 */
export function regimenChangesIn(
  medications: readonly { id: number; regimens: readonly RegimenInput[] }[],
  range: { preparedOn: ISODate; startDate: ISODate; endDate: ISODate },
): { medicationId: number; from: ISODate }[] {
  return medications.flatMap((m) => {
    const before = regimenAt(m.regimens, range.preparedOn) ?? ZERO;
    const change = m.regimens
      .filter((r) => r.effectiveFrom > range.preparedOn && r.effectiveFrom <= range.endDate && !sameDose(r, before))
      .reduce<RegimenInput | null>((a, r) => (!a || r.effectiveFrom < a.effectiveFrom ? r : a), null);
    return change ? [{ medicationId: m.id, from: change.effectiveFrom }] : [];
  });
}

/** Pills of a medication a box holds over all its days (the doses of its items, day by day). */
export function boxTotal(box: PillBoxRecord, medicationId: number): number {
  let halves = 0;
  for (let day = toDayNum(box.startDate); day <= toDayNum(box.endDate); day++) {
    const dose = boxDose(box, medicationId, fromDayNum(day));
    if (dose) halves += toHalves(dailyTotal(dose));
  }
  return halves / 2;
}

/** The days of a box that a box filled later took over, as runs of days. */
export function supersededDays(boxes: readonly PillBoxRecord[], box: PillBoxRecord): { start: ISODate; end: ISODate; by: PillBoxRecord }[] {
  const runs: { start: ISODate; end: ISODate; by: PillBoxRecord }[] = [];
  const asOf = "9999-12-31";
  for (let day = toDayNum(box.startDate); day <= toDayNum(box.endDate); day++) {
    const date = fromDayNum(day);
    const by = boxFor(boxes, date, asOf);
    if (!by || by.id === box.id) continue;
    const prev = runs[runs.length - 1];
    if (prev && prev.by.id === by.id && toDayNum(prev.end) + 1 === day) prev.end = date;
    else runs.push({ start: date, end: date, by });
  }
  return runs;
}

/**
 * Splits a medication's pills in the box over its packs, in the order its doses are taken (the
 * default first), each at most what that pack has by the records (`stock`); anything beyond
 * goes to the first. Counting a pack's bottles misses its share.
 */
export function boxShares(pills: number, stock: readonly number[]): number[] {
  if (stock.length === 0) return [];
  let left = toHalves(pills);
  const out = stock.map((s) => {
    const t = Math.min(Math.max(0, toHalves(s)), left);
    left -= t;
    return t;
  });
  out[0] += left;
  return out.map((h) => h / 2);
}
