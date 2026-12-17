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
  regimenChangesIn,
  supersededDays,
  type BoxBasis,
  type BoxMismatch,
  type PillBoxItem,
  type PillBoxRecord,
} from "@/lib/meds/pill-box";
import { SLOTS, SLOT_LABEL, dailyTotal, type Dose, type Moment } from "@/lib/meds/simulate";
import { shortDay } from "@/lib/meds/stay-effects";
import type { ActionResult, MedicationRecord } from "@/lib/meds/types";
import { pillBoxSchema, type PillBoxFields } from "@/lib/meds/validation";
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

/**
 * The day a box counts as filled when nobody says: the day of its first compartment, or today
 * for a box of days still to come (it cannot be filled later than today).
 */
const filledOn = (startDate: ISODate, today: ISODate) => (startDate < today ? startDate : today);

/** A box to refill the days where the boxes no longer match the regimen: today on, through the last such day. */
export function refillDraft(mismatches: readonly BoxMismatch[], now: Moment): BoxDraft | null {
  if (mismatches.length === 0) return null;
  const start = mismatches.reduce((a, x) => (x.start < a ? x.start : a), mismatches[0].start);
  const end = mismatches.reduce((a, x) => (x.end > a ? x.end : a), mismatches[0].end);
  return { preparedOn: now.date, startDate: start < now.date ? now.date : start, endDate: end };
}

/* ------------------------------------- dialog ------------------------------------- */

/** The days a new box is filled for (and when), to begin the form with. */
export interface BoxDraft {
  preparedOn: ISODate;
  startDate: ISODate;
  endDate: ISODate;
}

/** A new box goes on from where the boxes end (or the next dose), for a week. */
function nextDraft(boxes: readonly PillBoxRecord[], now: Moment): BoxDraft {
  const through = boxThrough(boxes, now);
  const startDate = through ? addDays(through, 1) : nextDoseDay(now);
  return { preparedOn: now.date, startDate, endDate: addDays(startDate, 6) };
}

export function PillBoxDialog({
  open,
  onOpenChange,
  boxes,
  medications,
  mismatches,
  now,
  draft,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  boxes: PillBoxRecord[];
  medications: MedicationRecord[];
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
          <DialogDescription>提前把几天的药分进药盒后，在这里记一下。</DialogDescription>
        </DialogHeader>
        {open && <PillBoxPanel boxes={boxes} medications={medications} mismatches={mismatches} now={now} draft={draft ?? null} />}
      </DialogContent>
    </Dialog>
  );
}

function PillBoxPanel({
  boxes,
  medications,
  mismatches,
  now,
  draft,
}: {
  boxes: PillBoxRecord[];
  medications: MedicationRecord[];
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
        <p className="text-xs text-muted-foreground">药盒里的药也算在余量里。盘点时只数药瓶，药盒里的会自动加上。</p>
      </div>

      {mismatches.length > 0 && (
        <div className="grid gap-2 rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-sm text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-200">
          <p className="flex items-start gap-1.5 font-medium">
            <TriangleAlertIcon className="mt-0.5 size-4 shrink-0" />
            规律改了，药盒要重配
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
                按新规律重配 {spanText(refill.startDate, refill.endDate, today)}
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
            key={`${adding.preparedOn}|${adding.startDate}|${adding.endDate}`}
            medications={medications}
            boxes={boxes}
            now={now}
            draft={adding}
            onSubmit={addPillBox}
            onDone={() => {
              setAdding(null);
              toast.success("已记下这次配药");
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
                  now={now}
                  editing={b}
                  draft={b}
                  onSubmit={(f) => updatePillBox(b.id, f)}
                  onDone={() => {
                    setEditing(null);
                    toast.success("已保存");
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

/**
 * The form's rows for a range: every medication with something to take, its doses from the
 * regimen. `prev` keeps what was said about each (in / out); a medication new to the list is in
 * the box for a new one and not said for one being edited.
 */
function rowsFor(
  medications: readonly MedicationRecord[],
  range: BoxDraft,
  basis: BoxBasis,
  prev: Rows,
  editing: boolean,
): Rows {
  const defaults = defaultBoxItems(medications, range, basis);
  const rows: Rows = {};
  for (const m of medications) {
    const segments = segmentsOf(defaults, m.id);
    const before = prev[m.id];
    if (segments.length) rows[m.id] = { state: before?.state ?? (editing ? "absent" : "in"), segments };
    else if (before?.state === "out") rows[m.id] = { state: "out", segments: [{ fromDate: range.startDate, doses: toText({ morning: 0, noon: 0, evening: 0 }) }] };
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
  const by = (basis: BoxBasis) => key(defaultBoxItems(medications.filter((m) => inBox.has(m.id)), box, basis));
  const own = key(box.items);
  return own === by("daily") ? "daily" : own === by("prepared") ? "prepared" : null;
}

/** A stored box as rows: its items as they are, what was left out, and the others with something to take. */
function rowsOfBox(medications: readonly MedicationRecord[], box: PillBoxRecord): Rows {
  const rows = rowsFor(medications, box, "daily", Object.fromEntries(box.leftOut.map((id) => [id, { state: "out", segments: [] }])), true);
  for (const id of new Set(box.items.map((i) => i.medicationId))) rows[id] = { state: "in", segments: segmentsOf(box.items, id) };
  return rows;
}

function PillBoxForm({
  medications,
  boxes,
  now,
  editing,
  draft,
  onSubmit,
  onDone,
  onCancel,
}: {
  medications: readonly MedicationRecord[];
  boxes: readonly PillBoxRecord[];
  now: Moment;
  /** The box being changed, if any. */
  editing?: PillBoxRecord;
  draft: BoxDraft;
  onSubmit: (fields: PillBoxFields) => Promise<ActionResult>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const today = now.date;
  const uid = useId();
  const [range, setRange] = useState<BoxDraft>({ preparedOn: draft.preparedOn, startDate: draft.startDate, endDate: draft.endDate });
  // The day the box was filled is asked only when someone wants to say it: by default it is the
  // first day's (or today, for days still to come), which is all a count needs to know.
  const [askFilled, setAskFilled] = useState(() => draft.preparedOn !== filledOn(draft.startDate, today));
  // A stored box shows the basis its doses follow; none when they were changed by hand.
  const [basis, setBasis] = useState<BoxBasis | null>(() => (editing ? basisOf(medications, editing) : "daily"));
  const [rows, setRows] = useState<Rows>(() => (editing ? rowsOfBox(medications, editing) : rowsFor(medications, range, "daily", {}, false)));
  const [refilled, setRefilled] = useState(false);
  const { pending, error, setError, submit } = useActionForm();

  /** New days or a new basis: the doses follow the regimen again; in / out stays as said. */
  const change = (next: BoxDraft, nextBasis: BoxBasis = basis ?? "daily") => {
    setError(null);
    setRange(next);
    setBasis(nextBasis);
    setRows((r) => rowsFor(medications, next, nextBasis, r, !!editing));
    if (editing) setRefilled(true);
  };
  const days = dayCount(range.startDate, range.endDate);
  const length = Math.max(1, days);
  const setStart = (startDate: ISODate) => {
    const preparedOn = !askFilled ? filledOn(startDate, today) : range.preparedOn > startDate ? startDate : range.preparedOn;
    change({ preparedOn, startDate, endDate: addDays(startDate, length - 1) });
  };
  const setDays = (n: number) => change({ ...range, endDate: addDays(range.startDate, n - 1) });

  const changes = regimenChangesIn(medications, range);
  const changeDays = [...new Set(changes.map((c) => c.from))].sort();
  const changedNames = [...new Set(changes.map((c) => medications.find((m) => m.id === c.medicationId)?.name ?? ""))];
  const shown = medications.filter((m) => rows[m.id]);

  // The days this box shares with others: the one filled later holds them.
  const valid = range.endDate >= range.startDate;
  const self: PillBoxRecord = { id: editing?.id ?? Number.MAX_SAFE_INTEGER, ...range, items: [], leftOut: [] };
  const others = boxes.filter((b) => b.id !== editing?.id);
  const together = valid ? [...others, self] : others;
  const takesOver = [...new Set(others.flatMap((b) => supersededDays(together, b).filter((r) => r.by.id === self.id).map((r) => spanText(r.start, r.end, today))))];
  const keptBy = valid ? [...new Set(supersededDays(together, self).map((r) => spanText(r.start, r.end, today)))] : [];

  const setRow = (id: number, patch: Partial<MedRow>) => setRows((r) => ({ ...r, [id]: { ...r[id], ...patch } }));
  const totalOf = (row: MedRow) => {
    const items = row.segments.flatMap((s) => {
      const d = parseDose(s.doses);
      return d ? [{ medicationId: 0, fromDate: s.fromDate, ...d }] : [];
    });
    return valid ? boxTotal({ ...self, items }, 0) : 0;
  };

  return (
    <form
      className="grid gap-4"
      onSubmit={(e) => {
        e.preventDefault();
        const items: PillBoxFields["items"] = [];
        const leftOut: number[] = [];
        for (const m of shown) {
          const row = rows[m.id];
          if (row.state === "out") leftOut.push(m.id);
          if (row.state !== "in") continue;
          const segments = row.segments.map((s) => ({ fromDate: s.fromDate, dose: parseDose(s.doses) }));
          if (segments.some((s) => !s.dose)) return setError(`${medName(m)}：颗数只能是整数或半颗`);
          if (segments.every((s) => dailyTotal(s.dose!) === 0)) continue;
          items.push(...segments.map((s) => ({ medicationId: m.id, fromDate: s.fromDate, ...s.dose! })));
        }
        const parsed = pillBoxSchema.safeParse({ ...range, items, leftOut });
        if (!parsed.success) return setError(parsed.error.issues[0]?.message ?? "输入无效");
        submit(() => onSubmit(parsed.data), onDone);
      }}
    >
      <div className="grid gap-2">
        <span className="text-sm font-medium">药盒里装的是哪几天的药</span>
        <div className="grid gap-2 sm:grid-cols-2">
          <div className="grid gap-1">
            <Label htmlFor={`${uid}-start`} className="text-xs text-muted-foreground">
              第一天
            </Label>
            <DatePicker id={`${uid}-start`} label="药盒第一天" value={range.startDate} today={today} onChange={setStart} />
          </div>
          <div className="grid gap-1">
            <Label htmlFor={`${uid}-end`} className="text-xs text-muted-foreground">
              最后一天
            </Label>
            <DatePicker id={`${uid}-end`} label="药盒最后一天" value={range.endDate} today={today} onChange={(endDate) => change({ ...range, endDate })} />
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-1.5 text-sm">
          <span className={cn("tabular-nums", days > 0 ? "text-muted-foreground" : "text-destructive")}>
            {days > 0 ? `共 ${days} 天` : "最后一天不能早于第一天"}
          </span>
          {[7, 10, 14].map((n) => (
            <Button key={n} type="button" size="xs" variant={days === n ? "secondary" : "outline"} onClick={() => setDays(n)}>
              {n} 天
            </Button>
          ))}
        </div>
        {askFilled ? (
          <div className="grid gap-1 sm:max-w-[calc(50%-0.25rem)]">
            <Label htmlFor={`${uid}-filled`} className="text-xs text-muted-foreground">
              哪天分好的（选填，记不清就不用改）
            </Label>
            <DatePicker
              id={`${uid}-filled`}
              label="分药日期"
              value={range.preparedOn}
              max={filledOn(range.startDate, today)}
              today={today}
              onChange={(preparedOn) => change({ ...range, preparedOn })}
            />
          </div>
        ) : (
          <button type="button" className="justify-self-start text-xs text-muted-foreground underline-offset-4 hover:text-foreground hover:underline" onClick={() => setAskFilled(true)}>
            比第一天提前几天就分好了？（选填）
          </button>
        )}
      </div>

      {changes.length > 0 && (
        <div className="grid gap-2 rounded-lg border border-sky-300 bg-sky-50/60 p-3 text-sm dark:border-sky-800 dark:bg-sky-950/40">
          <p>
            {changeDays.map((d) => shortDay(d, today)).join("、")} 起换了新规律（{changedNames.join("、")}）。换了之后的那几天，药盒里分的是：
          </p>
          <div role="radiogroup" aria-label="药盒里分的是新规律还是旧规律" className="grid gap-1.5 sm:grid-cols-2">
            {(
              [
                ["daily", "新规律", "分药时已经按新规律分好"],
                ["prepared", "旧规律", "分药时还没换；之后会提醒重配"],
              ] as const
            ).map(([value, label, hint]) => (
              <button
                key={value}
                type="button"
                role="radio"
                aria-checked={basis === value}
                onClick={() => change(range, value)}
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
                      {on ? `共 ${fmtQty(totalOf(row))} 颗` : row.state === "out" ? "不放药盒" : "没放"}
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
                                  segments: row.segments.map((x, j) =>
                                    j === i ? { ...x, doses: { ...x.doses, [slot]: e.target.value.replace(/[^\d.]/g, "") } } : x,
                                  ),
                                })
                              }
                            />
                          </span>
                        ))}
                        <span className="text-xs text-muted-foreground">颗</span>
                      </div>
                    ))}
                </li>
              );
            })}
          </ul>
        )}
        <p className="text-xs text-muted-foreground">
          已按服用规律填好，和实际分的不一样就改。不放药盒的药，把勾去掉。
          {refilled && editing && " 改了日期，颗数已按规律重新填好。"}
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
