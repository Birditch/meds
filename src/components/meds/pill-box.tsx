"use client";

import { PencilIcon, PlusIcon, TriangleAlertIcon } from "lucide-react";
import { useId, useMemo, useState } from "react";
import { toast } from "sonner";
import { addPillBox, deletePillBox, updatePillBox } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { addDays, diffDays, fmtDate, type ISODate } from "@/lib/meds/dates";
import { fmtQty } from "@/lib/meds/format";
import {
  boxFor,
  boxThrough,
  boxTotal,
  defaultBoxItems,
  inBox,
  regimenChangesIn,
  supersededDays,
  templateBox,
  withHabits,
  type BoxBasis,
  type BoxMismatch,
  type PillBoxItem,
  type PillBoxRecord,
} from "@/lib/meds/pill-box";
import { SLOTS, SLOT_LABEL, dailyTotal, type Dose, type Moment } from "@/lib/meds/simulate";
import { shortDay } from "@/lib/meds/stay-effects";
import type { ActionResult, MedicationRecord } from "@/lib/meds/types";
import { PILL_BOX_MAX_DAYS, pillBoxSchema, type BoxDrawsFields, type PillBoxFields } from "@/lib/meds/validation";
import { cn } from "@/lib/utils";
import { DatePicker } from "./date-picker";
import { FormError, SubmitButton, useActionForm } from "./forms";
import { ConfirmDelete } from "./history";

/* ------------------------------------- words ------------------------------------- */

const medName = (m: Pick<MedicationRecord, "name" | "dosage">) => `${m.name} ${m.dosage}`;
const dayCount = (start: ISODate, end: ISODate) => diffDays(end, start) + 1;
/** "01.01–01.05", "01.03" for one day. */
export const spanText = (start: ISODate, end: ISODate, ref: ISODate) =>
  start === end ? shortDay(start, ref) : `${shortDay(start, ref)}–${shortDay(end, ref)}`;

/** "早1 晚1": the doses taken, the slots without one left out; "不吃" when there are none. */
export function doseWords(d: Dose): string {
  const parts = SLOTS.filter((s) => d[s] > 0).map((s) => `${SLOT_LABEL[s]}${fmtQty(d[s])}`);
  return parts.length ? parts.join(" ") : "不吃";
}

/** The day the next dose is on: today, or tomorrow once today's evening is behind. */
export const nextDoseDay = (now: Moment) => (now.slotsDone >= SLOTS.length ? addDays(now.date, 1) : now.date);

/** "12.20–12.24 药盒里是早1 晚1，现在要吃早2 晚1" */
export function mismatchText(x: BoxMismatch, ref: ISODate): string {
  const when = spanText(x.start, x.end, ref);
  if (!x.boxed) return `${when} 要吃${doseWords(x.regimen)}，药盒里没有`;
  if (dailyTotal(x.regimen) === 0) return `${when} 已经不用吃了，药盒里还有（${doseWords(x.boxed)}）`;
  return `${when} 药盒里是${doseWords(x.boxed)}，现在要吃${doseWords(x.regimen)}`;
}

/** What a medication's items in a box say: "早1 晚1", or one part per change ("12.27 起早1 晚1；01.01 起早2 晚1"). */
function itemsText(items: readonly PillBoxItem[], ref: ISODate): string {
  if (items.length === 1) return doseWords(items[0]);
  return items.map((i) => `${shortDay(i.fromDate, ref)} 起${doseWords(i)}`).join("；");
}

/** "2026.12.17 周四（今天）" */
const dayText = (date: ISODate, today: ISODate) =>
  `${fmtDate(date)}${date === today ? "（今天）" : date === addDays(today, 1) ? "（明天）" : ""}`;

/** Half pills: what is left of `a` after `b`, never below 0. */
const excess = (a: number, b: number) => Math.max(0, Math.round((a - b) * 2) / 2);

/**
 * The day a box counts as filled: the day of its first compartment, or today for a box of days
 * still to come (it cannot be filled later than today).
 */
const filledOn = (startDate: ISODate, today: ISODate) => (startDate < today ? startDate : today);

/** A box to refill the days where the boxes no longer match the regimen: today on, through the last such day. */
export function refillDraft(mismatches: readonly BoxMismatch[], now: Moment): BoxDraft | null {
  if (mismatches.length === 0) return null;
  const start = mismatches.reduce((a, x) => (x.start < a ? x.start : a), mismatches[0].start);
  const end = mismatches.reduce((a, x) => (x.end > a ? x.end : a), mismatches[0].end);
  return { startDate: start < now.date ? now.date : start, endDate: end };
}

/* ------------------------------------- dialog ------------------------------------- */

/** The days a new box is filled for, to begin the form with. */
export interface BoxDraft {
  startDate: ISODate;
  endDate: ISODate;
}

const DAY_CHOICES = [7, 14, 15, 28] as const;

/** A new box goes on from where the boxes end (or the next dose), for as many days as the last one. */
function nextDraft(boxes: readonly PillBoxRecord[], now: Moment): BoxDraft {
  const through = boxThrough(boxes, now);
  const startDate = through ? addDays(through, 1) : nextDoseDay(now);
  const last = templateBox(boxes);
  const days = last ? Math.min(dayCount(last.startDate, last.endDate), PILL_BOX_MAX_DAYS) : 7;
  return { startDate, endDate: addDays(startDate, days - 1) };
}

export function PillBoxDialog({
  open,
  onOpenChange,
  boxes,
  medications,
  stock,
  mismatches,
  now,
  draft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boxes: PillBoxRecord[];
  medications: MedicationRecord[];
  /** Each medication's current stock now (今日当前剩余). */
  stock: ReadonlyMap<number, number>;
  /** Where the boxes no longer match the regimen (boxMismatches at `now`). */
  mismatches: BoxMismatch[];
  now: Moment;
  /** Open with the form for these days (重配). */
  draft?: BoxDraft | null;
}) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[94vh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle>药盒</DialogTitle>
          <DialogDescription>把几天的药分进药盒后，在这里记一下：配了几天就行。</DialogDescription>
        </DialogHeader>
        {open && (
          <PillBoxPanel boxes={boxes} medications={medications} stock={stock} mismatches={mismatches} now={now} draft={draft ?? null} />
        )}
      </DialogContent>
    </Dialog>
  );
}

function PillBoxPanel({
  boxes,
  medications,
  stock,
  mismatches,
  now,
  draft,
}: {
  boxes: PillBoxRecord[];
  medications: MedicationRecord[];
  stock: ReadonlyMap<number, number>;
  mismatches: BoxMismatch[];
  now: Moment;
  draft: BoxDraft | null;
}) {
  const today = now.date;
  const [adding, setAdding] = useState<BoxDraft | null>(() => draft ?? (boxes.length === 0 ? nextDraft(boxes, now) : null));
  const [editing, setEditing] = useState<number | null>(null);
  const byId = useMemo(() => new Map(medications.map((m) => [m.id, m])), [medications]);
  const through = boxThrough(boxes, now);
  const rows = [...boxes].sort((a, b) => (a.startDate !== b.startDate ? (a.startDate < b.startDate ? 1 : -1) : b.id - a.id));
  const refill = refillDraft(mismatches, now);
  const saved = (message: string, drew: boolean) => toast.success(drew ? `${message}，多出的药已从储备转到当前剩余` : message);

  return (
    <div className="grid gap-4">
      <div className="grid gap-1 rounded-lg bg-muted/50 px-3 py-2 text-sm">
        <p>
          {through ? (
            <>
              药盒配到 <b className="tabular-nums">{fmtDate(through)}</b>，还剩 {dayCount(nextDoseDay(now), through)} 天。
            </>
          ) : (
            <span className="text-muted-foreground">药盒里没有接下来要吃的药。</span>
          )}
        </p>
        <p className="text-xs text-muted-foreground">药盒里的药算在“今日当前剩余”里，卡片上的“已配”是其中放进药盒的。盘点时只数药瓶，药盒里的会自动加上。</p>
      </div>

      {mismatches.length > 0 && (
        <div className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <p className="flex items-start gap-1.5 font-medium">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            药方改了，药盒要重配
          </p>
          <ul className="grid gap-0.5 text-xs">
            {mismatches.map((x) => {
              const m = byId.get(x.medicationId);
              return (
                <li key={`${x.boxId}-${x.medicationId}-${x.start}`}>
                  {m ? medName(m) : "已删除的药"}：{mismatchText(x, today)}
                </li>
              );
            })}
          </ul>
          {refill && (
            <div>
              <Button
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  setEditing(null);
                  setAdding(refill);
                }}
              >
                按新药方重配 {spanText(refill.startDate, refill.endDate, today)}
              </Button>
            </div>
          )}
        </div>
      )}

      <div className="flex items-center justify-between gap-2">
        <span className="text-sm font-medium">配药记录</span>
        <Button
          size="sm"
          variant={adding ? "secondary" : "outline"}
          onClick={() => {
            setAdding((a) => (a ? null : nextDraft(boxes, now)));
            setEditing(null);
          }}
        >
          <PlusIcon />
          记一次配药
        </Button>
      </div>

      {adding && (
        <div className="rounded-lg border bg-muted/30 p-3">
          <PillBoxForm
            key={`${adding.startDate}|${adding.endDate}`}
            medications={medications}
            boxes={boxes}
            stock={stock}
            now={now}
            draft={adding}
            onSubmit={addPillBox}
            onDone={(drew) => {
              setAdding(null);
              saved("已记下这次配药", drew);
            }}
            onCancel={() => setAdding(null)}
          />
        </div>
      )}

      {rows.length === 0 && !adding && <p className="text-sm text-muted-foreground">还没有配药记录。</p>}
      {rows.length > 0 && (
        <ul className="divide-y rounded-lg border">
          {rows.map((b) =>
            editing === b.id ? (
              <li key={b.id} className="bg-muted/30 p-3">
                <PillBoxForm
                  medications={medications}
                  boxes={boxes}
                  stock={stock}
                  now={now}
                  editing={b}
                  draft={b}
                  onSubmit={(f, d) => updatePillBox(b.id, f, d)}
                  onDone={(drew) => {
                    setEditing(null);
                    saved("已保存", drew);
                  }}
                  onCancel={() => setEditing(null)}
                />
              </li>
            ) : (
              <BoxRow
                key={b.id}
                box={b}
                boxes={boxes}
                byId={byId}
                now={now}
                onEdit={() => {
                  setEditing(b.id);
                  setAdding(null);
                }}
              />
            ),
          )}
        </ul>
      )}
    </div>
  );
}

function BoxRow({
  box,
  boxes,
  byId,
  now,
  onEdit,
}: {
  box: PillBoxRecord;
  boxes: readonly PillBoxRecord[];
  byId: Map<number, MedicationRecord>;
  now: Moment;
  onEdit: () => void;
}) {
  const today = now.date;
  const next = nextDoseDay(now);
  let ahead = 0;
  for (let d = box.startDate > next ? box.startDate : next; d <= box.endDate; d = addDays(d, 1)) {
    if (boxFor(boxes, d, today)?.id === box.id) ahead++;
  }
  const state =
    ahead === 0
      ? box.endDate < next
        ? { label: "已吃完", variant: "secondary" as const }
        : { label: "已重配", variant: "secondary" as const }
      : box.startDate > today
        ? { label: "未开始", variant: "outline" as const }
        : { label: "在用", variant: "default" as const };
  const medIds = [...new Set(box.items.map((i) => i.medicationId))];
  const redone = supersededDays(boxes, box);
  const range = spanText(box.startDate, box.endDate, today);
  return (
    <li className="grid gap-1.5 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <span className="font-medium tabular-nums">{range}</span>
        <span className="text-xs text-muted-foreground tabular-nums">
          {dayCount(box.startDate, box.endDate)} 天
        </span>
        <Badge variant={state.variant}>{state.label}</Badge>
        <div className="ml-auto flex">
          <Button variant="ghost" size="icon-sm" aria-label={`修改 ${range} 的配药`} className="text-muted-foreground" onClick={onEdit}>
            <PencilIcon />
          </Button>
          <ConfirmDelete
            title="删除这次配药记录？"
            description={`${fmtDate(box.startDate)} – ${fmtDate(box.endDate)}。只删除这条记录，余量不变。`}
            onConfirm={() => deletePillBox(box.id)}
          />
        </div>
      </div>
      <ul className="grid gap-0.5 text-xs text-muted-foreground tabular-nums">
        {medIds.map((id) => {
          const m = byId.get(id);
          const items = box.items.filter((i) => i.medicationId === id);
          return (
            <li key={id}>
              <span className="text-foreground">{m ? medName(m) : "已删除的药"}</span>：{itemsText(items, today)}，共 {fmtQty(boxTotal(box, id))} 颗
            </li>
          );
        })}
      </ul>
      {box.leftOut.length > 0 && (
        <p className="text-xs text-muted-foreground">
          不放药盒：{box.leftOut.map((id) => (byId.get(id) ? medName(byId.get(id)!) : "已删除的药")).join("、")}
        </p>
      )}
      {redone.map((t) => (
        <p key={t.start} className="text-xs text-muted-foreground">
          {spanText(t.start, t.end, today)} 已重配，以重配的为准
        </p>
      ))}
    </li>
  );
}

/* -------------------------------------- form -------------------------------------- */

type DoseText = Record<keyof Dose, string>;
/** in: in the box; out: kept out on purpose; absent: not in it, nothing said (an older box). */
type RowState = "in" | "out" | "absent";
interface MedRow {
  state: RowState;
  segments: { fromDate: ISODate; doses: DoseText }[];
}
type Rows = Record<number, MedRow>;
type DaySpan = { startDate: ISODate; endDate: ISODate };

const NONE: Dose = { morning: 0, noon: 0, evening: 0 };
const toText = (d: Dose): DoseText => ({ morning: fmtQty(d.morning), noon: fmtQty(d.noon), evening: fmtQty(d.evening) });
const segmentsOf = (items: readonly PillBoxItem[], id: number) =>
  items
    .filter((i) => i.medicationId === id)
    .sort((a, b) => (a.fromDate < b.fromDate ? -1 : 1))
    .map((i) => ({ fromDate: i.fromDate, doses: toText(i) }));

/** A dose typed in: "" is 0; null when it is not a number of whole or half pills. */
function parseDose(d: DoseText): Dose | null {
  const values = SLOTS.map((s) => (d[s].trim() === "" ? 0 : Number(d[s])));
  if (values.some((v) => !Number.isFinite(v) || v < 0 || v > 100 || !Number.isInteger(v * 2))) return null;
  return { morning: values[0], noon: values[1], evening: values[2] };
}

/** Days typed in, when they are a whole number a box can hold. */
function parseDays(text: string): number | null {
  const n = Number(text);
  return text !== "" && Number.isInteger(n) && n >= 1 && n <= PILL_BOX_MAX_DAYS ? n : null;
}

/**
 * The form's rows for some days: every medication with something to take, its doses from the
 * regimen, filled in the way `template` was (what it kept out, the doses it left empty). `prev`
 * keeps what was said about each (in / out); one not said yet follows the template for a new box,
 * and is not said for a box being edited.
 */
function rowsFor(
  medications: readonly MedicationRecord[],
  range: DaySpan,
  basis: BoxBasis,
  template: PillBoxRecord | null,
  prev: Rows,
  editing: boolean,
): Rows {
  const defaults = defaultBoxItems(medications, range, basis);
  const habits = withHabits(defaults, template, medications);
  const rows: Rows = {};
  for (const m of medications) {
    const full = segmentsOf(defaults, m.id);
    const usual = segmentsOf(habits.items, m.id);
    const state = prev[m.id]?.state ?? (editing ? "absent" : usual.length ? "in" : "out");
    if (full.length) rows[m.id] = { state, segments: usual.length ? usual : full };
    else if (state === "out" && prev[m.id]) rows[m.id] = { state, segments: [{ fromDate: range.startDate, doses: toText(NONE) }] };
  }
  return rows;
}

/** The basis a stored box's doses follow, if they follow one (only the medications in it are compared). */
function basisOf(medications: readonly MedicationRecord[], box: PillBoxRecord): BoxBasis | null {
  const key = (items: readonly PillBoxItem[]) =>
    items
      .map((i) => `${i.medicationId}|${i.fromDate}|${i.morning}|${i.noon}|${i.evening}`)
      .sort()
      .join(";");
  const inBox = new Set(box.items.map((i) => i.medicationId));
  const by = (basis: BoxBasis) => key(withHabits(defaultBoxItems(medications.filter((m) => inBox.has(m.id)), box, basis), box, medications).items);
  const own = key(box.items);
  return own === by("first") ? "first" : own === by("daily") ? "daily" : null;
}

/** A stored box as rows: its items as they are, what was left out, and the others with something to take. */
function rowsOfBox(medications: readonly MedicationRecord[], box: PillBoxRecord): Rows {
  const prev: Rows = Object.fromEntries(box.leftOut.map((id) => [id, { state: "out" as const, segments: [] }]));
  const rows = rowsFor(medications, box, "first", box, prev, true);
  for (const id of new Set(box.items.map((i) => i.medicationId))) rows[id] = { state: "in", segments: segmentsOf(box.items, id) };
  return rows;
}

function PillBoxForm({
  medications,
  boxes,
  stock,
  now,
  editing,
  draft,
  onSubmit,
  onDone,
  onCancel,
}: {
  medications: readonly MedicationRecord[];
  boxes: readonly PillBoxRecord[];
  stock: ReadonlyMap<number, number>;
  now: Moment;
  /** The box being changed, if any. */
  editing?: PillBoxRecord;
  draft: BoxDraft;
  onSubmit: (fields: PillBoxFields, draws: BoxDrawsFields) => Promise<ActionResult>;
  /** Saved; `drew`: some pills were taken out of the reserve into the stock. */
  onDone: (drew: boolean) => void;
  onCancel: () => void;
}) {
  const today = now.date;
  const uid = useId();
  // A new box is filled the way the last one was; a box being changed, the way it was.
  const template = editing ?? templateBox(boxes);
  const [start, setStart] = useState(draft.startDate);
  const [days, setDays] = useState(() => dayCount(draft.startDate, draft.endDate));
  const [daysText, setDaysText] = useState(() => String(days));
  // The first day is the day after the boxes end: changed only to record an older box.
  const [pickStart, setPickStart] = useState(false);
  // A stored box shows the basis its doses follow; none when they were changed by hand.
  const [basis, setBasis] = useState<BoxBasis | null>(() => (editing ? basisOf(medications, editing) : "first"));
  const [rows, setRows] = useState<Rows>(() =>
    editing ? rowsOfBox(medications, editing) : rowsFor(medications, draft, "first", template, {}, false),
  );
  const [refilled, setRefilled] = useState(false);
  /** Medications whose extra pills in the box did not come out of the reserve. */
  const [noDraw, setNoDraw] = useState<ReadonlySet<number>>(() => new Set());
  const { pending, error, setError, submit } = useActionForm();

  const range: DaySpan = { startDate: start, endDate: addDays(start, days - 1) };
  const preparedOn = editing && start === editing.startDate ? editing.preparedOn : filledOn(start, today);
  const daysOk = parseDays(daysText) === days;

  /** New days or a new basis: the doses follow the regimen again; in / out stays as said. */
  const change = (nextStart: ISODate, nextDays: number, nextBasis: BoxBasis = basis ?? "first") => {
    setError(null);
    setStart(nextStart);
    setDays(nextDays);
    setBasis(nextBasis);
    setRows((r) => rowsFor(medications, { startDate: nextStart, endDate: addDays(nextStart, nextDays - 1) }, nextBasis, template, r, !!editing));
    if (editing) setRefilled(true);
  };
  const typeDays = (text: string) => {
    const t = text.replace(/\D/g, "").slice(0, 3);
    setDaysText(t);
    const n = parseDays(t);
    if (n !== null && n !== days) change(start, n);
  };

  const changes = regimenChangesIn(medications, range);
  const changeDays = [...new Set(changes.map((c) => c.from))].sort();
  const changedNames = [...new Set(changes.map((c) => medications.find((m) => m.id === c.medicationId)?.name ?? ""))];
  const shown = medications.filter((m) => rows[m.id]);

  // What the rows put in the box (the doses that can be read), and the box with them.
  const items: PillBoxItem[] = shown.flatMap((m) =>
    rows[m.id].state !== "in"
      ? []
      : rows[m.id].segments.flatMap((s) => {
          const d = parseDose(s.doses);
          return d ? [{ medicationId: m.id, fromDate: s.fromDate, ...d }] : [];
        }),
  );
  const self: PillBoxRecord = { id: editing?.id ?? Number.MAX_SAFE_INTEGER, preparedOn, ...range, items, leftOut: [] };
  const others = boxes.filter((b) => b.id !== editing?.id);
  const together = [...others, self];
  // The days this box shares with others: the one filled later holds them.
  const takesOver = [...new Set(others.flatMap((b) => supersededDays(together, b).filter((r) => r.by.id === self.id).map((r) => spanText(r.start, r.end, today))))];
  const keptBy = [...new Set(supersededDays(together, self).map((r) => spanText(r.start, r.end, today)))];

  // The box holding more than the stock has: the rest came out of the reserve (配药时从储备拿的).
  const extraOf = (m: MedicationRecord) => {
    const boxed = inBox(together, m.id, now).pills;
    const have = stock.get(m.id) ?? 0;
    const extra = excess(boxed, have);
    return { boxed, have, extra, take: Math.min(extra, Math.max(0, m.reserve)) };
  };
  const draws: BoxDrawsFields = shown.flatMap((m) => {
    if (rows[m.id].state !== "in" || noDraw.has(m.id)) return [];
    const { take } = extraOf(m);
    return take > 0 ? [{ medicationId: m.id, quantity: take }] : [];
  });

  const setRow = (id: number, patch: Partial<MedRow>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  const totalOf = (id: number) => boxTotal(self, id);

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (!daysOk) return setError(`天数要在 1–${PILL_BOX_MAX_DAYS} 之间`);
        const leftOut: number[] = [];
        for (const m of shown) {
          const row = rows[m.id];
          if (row.state === "out") leftOut.push(m.id);
          if (row.state === "in" && row.segments.some((s) => !parseDose(s.doses))) return setError(`${medName(m)}：颗数只能是整数或半颗`);
        }
        const kept = new Set(items.filter((i) => dailyTotal(i) > 0).map((i) => i.medicationId));
        const parsed = pillBoxSchema.safeParse({ preparedOn, ...range, items: items.filter((i) => kept.has(i.medicationId)), leftOut });
        if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "输入无效");
        submit(() => onSubmit(parsed.data, draws), () => onDone(draws.length > 0));
      }}
    >
      <div className="grid gap-2">
        <Label htmlFor={`${uid}-days`} className="text-sm font-medium">
          配了几天的药
        </Label>
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <Input
            id={`${uid}-days`}
            inputMode="numeric"
            className="h-9 w-16 text-center tabular-nums"
            value={daysText}
            onChange={(e) => typeDays(e.target.value)}
          />
          <span>天</span>
          {DAY_CHOICES.map((n) => (
            <Button
              key={n}
              type="button"
              size="xs"
              variant={daysOk && days === n ? "secondary" : "outline"}
              onClick={() => {
                setDaysText(String(n));
                if (n !== days) change(start, n);
              }}
            >
              {n} 天
            </Button>
          ))}
        </div>
        <p className={cn("text-sm tabular-nums", daysOk ? "text-muted-foreground" : "text-destructive")}>
          {daysOk ? (
            <>
              从 <span className="text-foreground">{dayText(range.startDate, today)}</span> 到{" "}
              <span className="text-foreground">{dayText(range.endDate, today)}</span>
            </>
          ) : (
            `天数要在 1–${PILL_BOX_MAX_DAYS} 之间`
          )}
        </p>
        {pickStart ? (
          <div className="grid gap-1 sm:max-w-[calc(50%-0.25rem)]">
            <Label htmlFor={`${uid}-start`} className="text-xs text-muted-foreground">
              从哪天吃起（补记以前配的，就选那天）
            </Label>
            <DatePicker id={`${uid}-start`} label="药盒第一天" value={start} today={today} onChange={(d) => change(d, days)} />
          </div>
        ) : (
          <button
            type="button"
            className="justify-self-start text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline"
            onClick={() => setPickStart(true)}
          >
            不是从这天吃起？改开始日期（补记以前配的）
          </button>
        )}
      </div>

      {changes.length > 0 && (
        <div className="grid gap-2 rounded-lg border border-sky-300 bg-sky-50/60 p-3 text-sm dark:border-sky-800 dark:bg-sky-950/40">
          <p>
            {changeDays.map((d) => shortDay(d, today)).join("、")} 起药方要变（{changedNames.join("、")}）。那几天药盒里分的是：
          </p>
          <div role="radiogroup" aria-label="药方变了之后的那几天，药盒里分的是哪个药方" className="grid gap-1.5 sm:grid-cols-2">
            {(
              [
                ["first", "现在的药方", "到时候再重配，会提醒"],
                ["daily", "新药方", "已经按新药方分好了"],
              ] as const
            ).map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={basis === value}
                onClick={() => change(start, days, value)}
                className={cn(
                  "rounded-md border px-2.5 py-1.5 text-left transition-colors",
                  basis === value ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
                )}
              >
                {label}
                <span className="block text-xs opacity-80">{hint}</span>
              </button>
            ))}
          </div>
        </div>
      )}

      <div className="grid gap-2">
        <span className="text-sm font-medium">每种药每顿几颗</span>
        {shown.length === 0 ? (
          <p className="rounded-lg border border-dashed py-6 text-center text-sm text-muted-foreground">这几天没有要吃的药。</p>
        ) : (
          <ul className="grid gap-2">
            {shown.map((m) => {
              const row = rows[m.id];
              const on = row.state === "in";
              const x = on ? extraOf(m) : null;
              return (
                <li key={m.id} className={cn("grid gap-2 rounded-md border bg-background px-3 py-2", !on && "opacity-70")}>
                  <label className="flex items-center gap-2 text-sm">
                    <input
                      type="checkbox"
                      className="size-4 accent-primary"
                      checked={on}
                      onChange={(e) => setRow(m.id, { state: e.target.checked ? "in" : "out" })}
                    />
                    <span className="font-medium">{m.name}</span>
                    <span className="text-xs text-muted-foreground">{m.dosage}</span>
                    <span className="ml-auto text-xs text-muted-foreground tabular-nums">
                      {on ? `共 ${fmtQty(totalOf(m.id))} 颗` : row.state === "out" ? "不放药盒" : "没放"}
                    </span>
                  </label>
                  {on &&
                    row.segments.map((s, i) => (
                      <div key={s.fromDate} className="flex flex-wrap items-center gap-1.5 pl-6 text-sm">
                        {row.segments.length > 1 && (
                          <span className="w-16 text-xs text-muted-foreground tabular-nums">{shortDay(s.fromDate, today)} 起</span>
                        )}
                        {SLOTS.map((slot) => (
                          <span key={slot} className="flex items-center gap-1">
                            <span className="text-muted-foreground">{SLOT_LABEL[slot]}</span>
                            <Input
                              aria-label={`${m.name} ${row.segments.length > 1 ? `${shortDay(s.fromDate, today)} 起` : ""}${SLOT_LABEL[slot]}（颗）`}
                              inputMode="decimal"
                              placeholder="0"
                              className="h-8 w-14 text-center tabular-nums"
                              value={s.doses[slot]}
                              onChange={(e) =>
                                setRow(m.id, {
                                  segments: row.segments.map((y, j) =>
                                    j === i ? { ...y, doses: { ...y.doses, [slot]: e.target.value.replace(/[^\d.]/g, "") } } : y,
                                  ),
                                })
                              }
                            />
                          </span>
                        ))}
                        <span className="text-xs text-muted-foreground">颗</span>
                      </div>
                    ))}
                  {x && x.extra > 0 && (
                    <div className="ml-6 grid gap-1 rounded-md border border-amber-300 bg-amber-50 px-2.5 py-1.5 text-xs text-amber-900 tabular-nums dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
                      <p>
                        药盒里有 {fmtQty(x.boxed)} 颗，今日当前剩余只记了 {fmtQty(x.have)} 颗，多了 {fmtQty(x.extra)} 颗。
                      </p>
                      {x.take > 0 ? (
                        <label className="flex items-start gap-1.5">
                          <input
                            type="checkbox"
                            className="mt-px size-3.5 shrink-0 accent-primary"
                            checked={!noDraw.has(m.id)}
                            onChange={(e) =>
                              setNoDraw((s) => {
                                const next = new Set(s);
                                if (e.target.checked) next.delete(m.id);
                                else next.add(m.id);
                                return next;
                              })
                            }
                          />
                          <span>
                            多的是从储备拿的：保存时从储备转 {fmtQty(x.take)} 颗到当前剩余（储备有 {fmtQty(m.reserve)} 颗）
                            {x.take < x.extra && `；还差 ${fmtQty(x.extra - x.take)} 颗，请再盘点一次`}
                          </span>
                        </label>
                      ) : (
                        <p>储备里也没有，保存后请盘点一次。</p>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          已按药方{template && !editing ? "和上次配药的样子" : ""}填好，和实际分的不一样就改。不放药盒的药，把勾去掉。
          {refilled && editing && " 改了天数，颗数已按药方重新填好。"}
        </p>
      </div>

      {(takesOver.length > 0 || keptBy.length > 0) && (
        <ul className="grid gap-1 text-xs text-muted-foreground">
          {takesOver.map((t) => (
            <li key={`over-${t}`}>{t} 之前配过，以这次为准。</li>
          ))}
          {keptBy.map((t) => (
            <li key={`kept-${t}`} className="text-amber-700 dark:text-amber-400">
              {t} 后来又重配过，这几天以重配的为准。
            </li>
          ))}
        </ul>
      )}

      <FormError>{error}</FormError>
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" onClick={onCancel}>
          取消
        </Button>
        <SubmitButton pending={pending}>保存</SubmitButton>
      </div>
    </form>
  );
}
