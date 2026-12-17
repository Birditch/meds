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
 * Where the box is out of date, from `now` on: days whose regimen began after the box was filled
 * (过时) and differs from what is in it, or asks for a medication that is not in it and was not
 * left out on purpose. Doses that differ from a regimen older than the box were put in that way on
 * purpose (only the morning one, say) and are left alone. So are hospital days (nothing is taken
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
        const current = regimenAt(m.regimens, date);
        const regimen = doseOf(current ?? ZERO);
        const newer = current !== null && current.effectiveFrom > box.preparedOn;
        const differs = newer && slots.some((i) => toHalves((boxed ?? ZERO)[SLOTS[i]]) !== toHalves(regimen[SLOTS[i]]));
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
export type BoxBasis = "daily" | "first";

/**
 * The doses a box for `[startDate, endDate]` gets to begin with, per medication (only those with
 * something to take): each day's regimen, one item per change ("daily"), or the first day's
 * regimen for every day ("first": filled before a new regimen inside those days was known).
 */
export function defaultBoxItems(
  medications: readonly { id: number; regimens: readonly RegimenInput[] }[],
  range: { startDate: ISODate; endDate: ISODate },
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
    if (basis === "first") {
      push(range.startDate, regimenAt(m.regimens, range.startDate) ?? ZERO);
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
 * Medications whose regimen changes after a box's first day and on or before its last: the box
 * may hold the new doses from then on ("daily") or still the first day's ("first").
 */
export function regimenChangesIn(
  medications: readonly { id: number; regimens: readonly RegimenInput[] }[],
  range: { startDate: ISODate; endDate: ISODate },
): { medicationId: number; from: ISODate }[] {
  return medications.flatMap((m) => {
    const before = regimenAt(m.regimens, range.startDate) ?? ZERO;
    const change = m.regimens
      .filter((r) => r.effectiveFrom > range.startDate && r.effectiveFrom <= range.endDate && !sameDose(r, before))
      .reduce<RegimenInput | null>((a, r) => (!a || r.effectiveFrom < a.effectiveFrom ? r : a), null);
    return change ? [{ medicationId: m.id, from: change.effectiveFrom }] : [];
  });
}

/** The box a new one is filled like: the one reaching furthest (the same day: the last filled). */
export function templateBox(boxes: readonly PillBoxRecord[]): PillBoxRecord | null {
  return boxes.reduce<PillBoxRecord | null>(
    (a, b) => (!a || b.endDate > a.endDate || (b.endDate === a.endDate && later(a, b) === b) ? b : a),
    null,
  );
}

/**
 * Doses filled in the way `template` was: medications it kept out stay out (listed in
 * `leftOut`), and a dose it left empty although the regimen of its day had one (only the morning
 * one went in, say) stays empty. Doses the regimen did not have then, and medications new to the
 * box, come in whole.
 */
export function withHabits(
  items: readonly PillBoxItem[],
  template: PillBoxRecord | null,
  medications: readonly { id: number; regimens: readonly RegimenInput[] }[],
): { items: PillBoxItem[]; leftOut: number[] } {
  if (!template) return { items: [...items], leftOut: [] };
  // Each medication's last item in the template, and the slots it left empty on purpose.
  const skipped = new Map<number, (keyof Dose)[]>();
  const lastOf = new Map<number, PillBoxItem>();
  for (const it of template.items) {
    const prev = lastOf.get(it.medicationId);
    if (!prev || it.fromDate > prev.fromDate) lastOf.set(it.medicationId, it);
  }
  for (const [id, was] of lastOf) {
    const regimen = regimenAt(medications.find((m) => m.id === id)?.regimens ?? [], was.fromDate) ?? ZERO;
    skipped.set(id, SLOTS.filter((s) => was[s] === 0 && regimen[s] > 0));
  }
  const out = new Set<number>();
  const kept: PillBoxItem[] = [];
  for (const it of items) {
    if (template.leftOut.includes(it.medicationId)) {
      out.add(it.medicationId);
      continue;
    }
    const empty = skipped.get(it.medicationId) ?? [];
    kept.push({ ...it, ...Object.fromEntries(empty.map((s) => [s, 0])) });
  }
  // A medication with nothing left in any of its items is not in the box.
  const some = new Set(kept.filter((it) => dailyTotal(it) > 0).map((it) => it.medicationId));
  return { items: kept.filter((it) => some.has(it.medicationId)), leftOut: [...out] };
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
