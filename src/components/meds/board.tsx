"use client";

import { ArchiveIcon, ChartSplineIcon, ClipboardListIcon, DatabaseIcon, LayoutGridIcon, PillIcon, PlusIcon, SearchIcon, SettingsIcon, TagIcon, TriangleAlertIcon, XIcon } from "lucide-react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useMemo, useState, useTransition } from "react";
import { toast } from "sonner";
import { fillBoxFromReserve } from "@/app/actions";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { fmtDate, fmtDay, type ISODate } from "@/lib/meds/dates";
import {
  describeReserve,
  describeShortfall,
  fmtQty,
  formatRegimen,
  hasRecords,
  intakeLabel,
  isTaking,
  packNote,
  packShares,
  type Intake,
  type MedicationStatus,
  type Tone,
} from "@/lib/meds/format";
import { boxMismatches, boxThrough, inBox, type BoxMismatch, type InBox } from "@/lib/meds/pill-box";
import { searchMedications } from "@/lib/meds/search";
import { SLOTS, SLOT_LABEL, SLOT_NAME } from "@/lib/meds/simulate";
import { drugKey, groupStrengths, sortStrengths } from "@/lib/meds/similar";
import { sortTags, tagLabel } from "@/lib/meds/tags";
import type { MedicationRecord, ReserveUseReason } from "@/lib/meds/types";
import { cn } from "@/lib/utils";
import { daysFromToday } from "@/lib/meds/visits";
import { BulkImportDialog } from "./bulk-import";
import { CatalogMatchDialog } from "./catalog-match-dialog";
import { DetailDialog } from "./detail-dialog";
import { useHasImportDraft } from "./import-draft";
import { AddSupplyDialog, CreateMedicationDialog, RegimenDialog, ReserveDialog, type ReserveTab } from "./medication-dialogs";
import { MissedDoseDialog } from "./missed-doses";
import { PageTitle } from "./page-title";
import { packLabel } from "./forms";
import { PackAmounts } from "./packs";
import { PillBoxDialog, mismatchText, refillDraft, type BoxDraft } from "./pill-box";
import { StatusBadge, toneText } from "./status-badge";
import { StrengthTabs } from "./strength-tabs";
import { TONE_CLASS, TagBadges } from "./tags";
import { useMeds, type MedsData } from "./use-meds";

type Panel = { kind: "supply" | "regimen" | "reserve" | "missed" | "detail"; id: number; reserveTab?: ReserveTab; reserveReason?: ReserveUseReason } | null;

/** 在吃 / 未在吃, kept in the URL (`?tab=inactive`) so it survives a reload and can be linked. */
type Tab = "active" | "inactive";
const TAB_LABEL: Record<Tab, string> = { active: "在吃", inactive: "未在吃" };

function tabHref(tab: Tab, search: string) {
  const params = new URLSearchParams(search);
  if (tab === "inactive") params.set("tab", "inactive");
  else params.delete("tab");
  const q = params.toString();
  return q ? `?${q}` : "/";
}

/** 药品: every medication's card, 在吃 first, with the dialogs that record supplies, regimens and counts. */
export function Board(data: MedsData) {
  const { medications, boxes } = data;
  const { clock, now, pauses, upcoming, statuses, intakes, taking, notTaking } = useMeds(data);
  // 药盒: what each medication has in it now, how far it goes, and where it no longer matches the regimen.
  const inBoxNow = useMemo(() => new Map(medications.map((m) => [m.id, inBox(boxes, m.id, now)])), [boxes, medications, now]);
  const boxedThrough = useMemo(() => boxThrough(boxes, now), [boxes, now]);
  const mismatches = useMemo(() => boxMismatches(boxes, medications, now, pauses), [boxes, medications, now, pauses]);
  const stockNow = useMemo(() => new Map(medications.map((m) => [m.id, statuses.get(m.id)?.balanceNow ?? 0])), [medications, statuses]);
  const [boxDialog, setBoxDialog] = useState<{ draft: BoxDraft | null } | null>(null);
  const openBoxes = (draft: BoxDraft | null = null) => setBoxDialog({ draft });
  const [creating, setCreating] = useState(false);
  const [importing, setImporting] = useState(false);
  const [matchingCatalog, setMatchingCatalog] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const [query, setQuery] = useState("");
  const [onlyNoPerBox, setOnlyNoPerBox] = useState(false);
  const [onlyTag, setOnlyTag] = useState<string | null>(null);
  /** The strength shown on each drug's card (by drugKey); its first one otherwise. */
  const [picked, setPicked] = useState<Record<string, number>>({});
  const hasImportDraft = useHasImportDraft();
  const searchParams = useSearchParams();
  const tab: Tab = searchParams.get("tab") === "inactive" ? "inactive" : "active";
  // The history API is wired into the router: useSearchParams follows without a server round trip.
  const showTab = (t: Tab) => window.history.pushState(null, "", tabHref(t, window.location.search));

  const nextVisit = upcoming[0];
  const gaps = taking.filter((m) => statuses.get(m.id)?.plan.beforeFirst).length;
  const inTab = tab === "active" ? taking : notTaking;

  const noPerBox = inTab.filter((m) => !m.perBox).length;
  const filterNoPerBox = onlyNoPerBox && noPerBox > 0;
  // Every tag in use, with how many medications of this tab carry it.
  const tagCounts = sortTags(medications.flatMap((m) => m.tags)).map((t) => [t, inTab.filter((m) => m.tags.includes(t)).length] as const);
  const filterTag = onlyTag && medications.some((m) => m.tags.includes(onlyTag)) ? onlyTag : null;
  const filtering = filterNoPerBox || filterTag !== null || query.trim() !== "";
  // One card per drug: its strengths (3mg / 6mg) are tabs on it.
  const match = (list: MedicationRecord[]) =>
    groupStrengths(
      searchMedications(
        list.filter((m) => (!filterNoPerBox || !m.perBox) && (!filterTag || m.tags.includes(filterTag))),
        query,
      ),
    );
  const matches = { active: match(taking), inactive: match(notTaking) };
  const shown = matches[tab];
  const other: Tab = tab === "active" ? "inactive" : "active";
  const count = (t: Tab) => matches[t].reduce((n, g) => n + g.length, 0);

  /** Every strength of a medication's drug, in or out of this tab, for the dialogs' tabs. */
  const strengthsOf = (m: MedicationRecord | null) =>
    m ? sortStrengths(medications.filter((x) => drugKey(x.name) === drugKey(m.name))) : [];
  const toneOf = (m: MedicationRecord): Tone | null => {
    const s = statuses.get(m.id);
    if (!s) return null;
    if (s.conclusion.tone === "danger") return "danger";
    return s.conclusion.tone === "warn" || s.plan.beforeFirst || s.shortfall ? "warn" : null;
  };
  const pick = (id: number) => {
    const m = medications.find((x) => x.id === id);
    if (m) setPicked((p) => ({ ...p, [drugKey(m.name)]: id }));
  };
  /** Another strength in an open dialog: the dialog and the card follow. */
  const switchTo = (id: number) => {
    pick(id);
    setPanel((p) => p && { ...p, id });
  };

  const open = (kind: NonNullable<Panel>["kind"]) => (panel?.kind === kind ? medications.find((m) => m.id === panel.id) ?? null : null);
  const close = (o: boolean) => !o && setPanel(null);
  const detail = open("detail");
  const current = panel ? (medications.find((m) => m.id === panel.id) ?? null) : null;
  const strengths = { strengths: strengthsOf(current), onPick: switchTo, tone: toneOf };

  return (
    <>
      <PageTitle
        title="药品"
        description={
          <span className="tabular-nums">
            今天 {fmtDate(clock.date)}（北京时间）· 共 {medications.length} 种药 ·{" "}
            <Link href="/visits" className="underline-offset-4 hover:text-foreground hover:underline">
              {nextVisit ? `下次就诊 ${fmtDate(nextVisit)}（${daysFromToday(nextVisit, clock.date)}）` : "还没安排下次就诊"}
            </Link>
            {boxedThrough && (
              <button type="button" className="ml-2 underline-offset-4 hover:text-foreground hover:underline" onClick={() => openBoxes()}>
                · 药盒配到 {fmtDate(boxedThrough)}
              </button>
            )}
            {mismatches.length > 0 && (
              <button
                type="button"
                className="ml-2 inline-flex items-center gap-1 text-amber-700 underline-offset-4 hover:underline dark:text-amber-400"
                onClick={() => openBoxes()}
              >
                <TriangleAlertIcon className="size-3.5" />
                药盒要重配（{new Set(mismatches.map((x) => x.medicationId)).size} 种药）
              </button>
            )}
            {gaps > 0 && (
              <Link href="/visits" className="ml-2 inline-flex items-center gap-1 text-amber-700 underline-offset-4 hover:underline dark:text-amber-400">
                <TriangleAlertIcon className="size-3.5" />
                {gaps} 种药等不到下次就诊
              </Link>
            )}
          </span>
        }
      >
        {medications.length > 0 && (
          <div className="relative flex-1 sm:w-72 sm:flex-none">
            <SearchIcon className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              type="search"
              aria-label="搜索药品"
              placeholder="搜索药品：名称、品牌、规格或拼音"
              className="pl-8"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
            />
          </div>
        )}
        <Button variant="outline" onClick={() => setImporting(true)} title={hasImportDraft ? "有没提交的录入内容，打开即可继续" : undefined}>
          <ClipboardListIcon />
          一键录入
          {hasImportDraft && (
            <Badge variant="secondary" className="h-4 px-1 text-[10px]">
              草稿
            </Badge>
          )}
        </Button>
        {medications.length > 0 && (
          <Button variant="outline" onClick={() => openBoxes()} title="把后面几天的药提前分进药盒后，在这里记下来">
            <LayoutGridIcon />
            药盒
          </Button>
        )}
        {medications.length > 0 && (
          <Button variant="outline" onClick={() => setMatchingCatalog(true)}>
            <DatabaseIcon />
            匹配药品库
          </Button>
        )}
        <Button onClick={() => setCreating(true)}>
          <PlusIcon />
          新增药品
        </Button>
      </PageTitle>

      {medications.length > 0 && (
        <div className="-mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <div role="tablist" aria-label="按是否在吃分开显示" className="inline-flex rounded-lg border p-0.5 text-sm">
            {(["active", "inactive"] as const).map((t) => (
              <a
                key={t}
                role="tab"
                aria-selected={tab === t}
                href={tabHref(t, searchParams.toString())}
                onClick={(e) => {
                  if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
                  e.preventDefault();
                  showTab(t);
                }}
                className={cn(
                  "inline-flex items-center gap-1.5 rounded-md px-3 py-1 transition-colors",
                  tab === t ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                )}
              >
                {TAB_LABEL[t]}
                <span className={cn("text-xs tabular-nums", tab === t ? "opacity-80" : "")}>
                  {filtering ? count(t) : t === "active" ? taking.length : notTaking.length}
                </span>
              </a>
            ))}
          </div>
          <p className="text-xs text-muted-foreground">
            {tab === "active"
              ? "当前按规律在吃的药（含之后才开始吃的）。"
              : "已停药或没设服用规律的药：不消耗、不需要开药，补的药进储备。改规律后会自动回到“在吃”，那时可以选拿多少储备到当前。"}
          </p>
        </div>
      )}

      {tagCounts.length > 0 && (
        <div className="-mt-2 flex flex-wrap items-center gap-1.5 text-xs" role="group" aria-label="按标签筛选">
          <span className="text-muted-foreground">标签</span>
          {tagCounts.map(([t, n]) => {
            const { short, label, tone } = tagLabel(t);
            const on = filterTag === t;
            return (
              <button
                key={t}
                type="button"
                aria-pressed={on}
                title={label}
                onClick={() => setOnlyTag(on ? null : t)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-full border px-2.5 transition-colors",
                  on ? TONE_CLASS[tone] : "text-muted-foreground hover:bg-muted hover:text-foreground",
                  n === 0 && !on && "opacity-50",
                )}
              >
                {short}
                <span className="tabular-nums opacity-70">{n}</span>
                {on && <XIcon className="size-3" />}
              </button>
            );
          })}
        </div>
      )}

      {noPerBox > 0 && (
        <div className="-mt-2 flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
          <button
            type="button"
            aria-pressed={filterNoPerBox}
            onClick={() => setOnlyNoPerBox((v) => !v)}
            className={cn(
              "inline-flex h-6 items-center gap-1 rounded-full border px-2.5 transition-colors",
              filterNoPerBox ? noPerBoxTag : "hover:bg-muted",
            )}
          >
            <TagIcon className="size-3" />
            未写明每盒颗数 {noPerBox} 种
            {filterNoPerBox && <XIcon className="size-3" />}
          </button>
          <span>这些药没法换算成盒数，就诊时只能按颗开；可在“一键录入”里补上。</span>
        </div>
      )}

      {medications.length === 0 ? (
        <div className="grid place-items-center gap-3 rounded-xl border border-dashed py-20 text-center">
          <PillIcon className="size-8 text-muted-foreground" />
          <p className="text-sm text-muted-foreground">还没有药品。添加第一种药，开始推算余量和吃完时间。</p>
          <div className="flex gap-2">
            <Button variant="outline" onClick={() => setImporting(true)}>
              <ClipboardListIcon />
              一键录入清单
            </Button>
            <Button variant="outline" onClick={() => setCreating(true)}>
              <PlusIcon />
              新增药品
            </Button>
          </div>
        </div>
      ) : shown.length === 0 ? (
        <div className="grid place-items-center gap-3 rounded-xl border border-dashed py-12 text-center">
          <p className="text-sm text-muted-foreground">
            {filtering
              ? `“${TAB_LABEL[tab]}”里${query.trim() ? `没有和“${query.trim()}”匹配的药品` : "没有符合筛选的药品"}${filterNoPerBox ? "（只看未写明每盒颗数的）" : ""}${filterTag ? `（只看“${tagLabel(filterTag).label}”）` : ""}`
              : tab === "active"
                ? "目前没有在吃的药。"
                : "没有未在吃的药。把一种药的服用规律改成早、中、晚都是 0（停药），它就会归到这里。"}
          </p>
          <div className="flex flex-wrap justify-center gap-2">
            {count(other) > 0 && (
              <Button variant="outline" size="sm" onClick={() => showTab(other)}>
                {filtering ? `“${TAB_LABEL[other]}”里有 ${count(other)} 个匹配` : `查看${TAB_LABEL[other]}的 ${count(other)} 种药`}
              </Button>
            )}
            {filtering && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  setQuery("");
                  setOnlyNoPerBox(false);
                  setOnlyTag(null);
                }}
              >
                清除搜索和筛选
              </Button>
            )}
          </div>
        </div>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {shown.map((group) => {
            const key = drugKey(group[0].name);
            const m = group.find((x) => x.id === picked[key]) ?? group[0];
            return (
              <MedicationCard
                key={key}
                medication={m}
                strengths={group}
                onPick={pick}
                tone={toneOf}
                status={statuses.get(m.id)!}
                intake={intakes.get(m.id)!}
                box={inBoxNow.get(m.id)!}
                boxMismatches={mismatches.filter((x) => x.medicationId === m.id)}
                onRefill={(x) => openBoxes(refillDraft(x, now))}
                onSupply={() => setPanel({ kind: "supply", id: m.id })}
                onRegimen={() => setPanel({ kind: "regimen", id: m.id })}
                onReserve={() => setPanel({ kind: "reserve", id: m.id })}
                onTransfer={() => setPanel({ kind: "reserve", id: m.id, reserveTab: "transfer" })}
                onDetail={() => setPanel({ kind: "detail", id: m.id })}
                onMissed={() => setPanel({ kind: "missed", id: m.id })}
                onTake={() => setPanel({ kind: "reserve", id: m.id, reserveTab: "use", reserveReason: "taken" })}
                today={clock.date}
              />
            );
          })}
        </div>
      )}

      <CreateMedicationDialog
        open={creating}
        onOpenChange={setCreating}
        today={clock.date}
        medications={medications}
        onSupply={(id) => setPanel({ kind: "supply", id })}
      />
      <BulkImportDialog open={importing} onOpenChange={setImporting} medications={medications} statuses={statuses} boxes={boxes} now={now} />
      <PillBoxDialog
        open={boxDialog !== null}
        onOpenChange={(o) => !o && setBoxDialog(null)}
        boxes={boxes}
        medications={medications}
        stock={stockNow}
        mismatches={mismatches}
        now={now}
        draft={boxDialog?.draft}
      />
      <CatalogMatchDialog open={matchingCatalog} onOpenChange={setMatchingCatalog} medications={medications} />
      <AddSupplyDialog medication={open("supply")} onOpenChange={close} today={clock.date} pauses={pauses} visits={upcoming} {...strengths} />
      <RegimenDialog medication={open("regimen")} onOpenChange={close} today={clock.date} {...strengths} />
      <ReserveDialog
        medication={open("reserve")}
        status={current ? (statuses.get(current.id) ?? null) : null}
        initialTab={panel?.reserveTab}
        initialReason={panel?.reserveReason}
        onOpenChange={close}
        today={clock.date}
        {...strengths}
      />
      <MissedDoseDialog
        medication={open("missed")}
        status={current ? (statuses.get(current.id) ?? null) : null}
        now={now}
        onOpenChange={close}
        {...strengths}
      />
      <DetailDialog
        {...strengths}
        medication={detail}
        status={detail ? statuses.get(detail.id) ?? null : null}
        now={now}
        visits={upcoming}
        stays={pauses}
        onOpenChange={close}
      />
    </>
  );
}

const noPerBoxTag =
  "border-amber-300 bg-amber-50 text-amber-900 dark:border-amber-800 dark:bg-amber-950 dark:text-amber-300";

function Row({ label, children }: { label: React.ReactNode; children: React.ReactNode }) {
  return (
    <div className="flex items-start justify-between gap-2">
      <span className="shrink-0 text-muted-foreground">{label}</span>
      <div className="grid justify-items-end text-right tabular-nums">{children}</div>
    </div>
  );
}

/**
 * 已配（药盒）: the pills of the stock already sorted into the pill box. More of them than the stock
 * has: the rest came out of the reserve when the box was filled, which 从储备补上 records.
 */
function BoxedRow({ medication, box, stock }: { medication: MedicationRecord; box: InBox; stock: number }) {
  const [pending, startTransition] = useTransition();
  const extra = Math.max(0, Math.round((box.pills - stock) * 2) / 2);
  const take = Math.min(extra, Math.max(0, medication.reserve));
  return (
    <Row label="已配（药盒）">
      <span>{fmtQty(box.pills)} 颗</span>
      <span className="text-xs text-muted-foreground">
        配到 {fmtDay(box.until!).slice(5)} · 算在剩余里{extra === 0 && `，药瓶里还有 ${fmtQty(stock - box.pills)} 颗`}
      </span>
      {extra > 0 && (
        <>
          <span className="text-xs text-amber-700 dark:text-amber-400">
            比今日当前剩余多 {fmtQty(extra)} 颗，{take > 0 ? "是配药时从储备拿的？" : "储备里也没有，请盘点一次"}
          </span>
          {take > 0 && (
            <button
              type="button"
              disabled={pending}
              className="text-xs text-primary underline-offset-4 hover:underline disabled:opacity-50"
              onClick={() =>
                startTransition(async () => {
                  const r = await fillBoxFromReserve(medication.id, take);
                  if (r.ok) toast.success(`已从储备转 ${fmtQty(take)} 颗到当前剩余`);
                  else toast.error(r.error);
                })
              }
            >
              从储备补上 {fmtQty(take)} 颗{take < extra ? `（储备只有这么多）` : ""}
            </button>
          )}
        </>
      )}
    </Row>
  );
}

function MedicationCard({
  medication,
  strengths,
  onPick,
  tone,
  status,
  intake,
  box,
  boxMismatches,
  onRefill,
  onSupply,
  onRegimen,
  onReserve,
  onTransfer,
  onDetail,
  onMissed,
  onTake,
  today,
}: {
  medication: MedicationRecord;
  /** The drug's strengths on this card (just `medication` when it has one). */
  strengths: readonly MedicationRecord[];
  onPick: (id: number) => void;
  tone: (m: MedicationRecord) => Tone | null;
  status: MedicationStatus;
  intake: Intake;
  /** Its pills in the pill box now. */
  box: InBox;
  /** Days ahead where the pill box no longer matches its regimen. */
  boxMismatches: BoxMismatch[];
  onRefill: (mismatches: BoxMismatch[]) => void;
  onSupply: () => void;
  onRegimen: () => void;
  onReserve: () => void;
  onTransfer: () => void;
  onDetail: () => void;
  onMissed: () => void;
  onTake: () => void;
  today: ISODate;
}) {
  const { conclusion, shortfall } = status;
  const next = status.plan.visits[0];
  // Several manufacturers: each one's stock and reserve under the total (their boxes differ).
  const multi = medication.packs.length > 1;
  const shares = packShares(medication, status);
  const balanceNote = packNote(status.balanceNow, medication);
  const reserveNote = packNote(medication.reserve, medication);
  const taking = isTaking(intake);
  const lastTake = medication.reserveLogs
    .filter((l) => l.reason === "taken")
    .reduce<MedicationRecord["reserveLogs"][number] | null>((a, l) => (!a || l.date > a.date || (l.date === a.date && l.recordedAt > a.recordedAt) ? l : a), null);
  // Today's doses not taken from the stock: missed, or taken from the reserve instead.
  const notFromStock = [
    ...medication.misses.filter((x) => x.date === today).map((x) => ({ slot: x.slot, text: `漏服 ${fmtQty(x.quantity)} 颗`, missed: true })),
    ...medication.reserveLogs
      .filter((l) => l.regular && l.date === today && l.timeOfDay)
      .map((l) => ({ slot: l.timeOfDay!, text: `吃储备 ${fmtQty(-l.delta)} 颗`, missed: false })),
  ].sort((a, b) => SLOTS.indexOf(a.slot) - SLOTS.indexOf(b.slot));
  // The status box already says 已停药 / 未设规律: the badge adds when.
  const intakeNote =
    intake.kind === "starting" ? intakeLabel(intake) : intake.kind === "stopped" ? `${fmtDate(intake.since)} 起停药` : null;
  return (
    <Card className="gap-4">
      <CardHeader>
        <div className="flex flex-wrap items-center gap-2">
          <CardTitle className="text-lg">
            {medication.name} {strengths.length < 2 && <span className="font-normal text-muted-foreground">{medication.dosage}</span>}
          </CardTitle>
          {intakeNote && (
            <Badge
              variant="outline"
              className={intake.kind === "starting" ? "border-sky-300 text-sky-800 dark:border-sky-800 dark:text-sky-300" : "text-muted-foreground"}
            >
              {intakeNote}
            </Badge>
          )}
          {!medication.perBox && (
            <Badge variant="outline" className={noPerBoxTag} title="没有每盒颗数：就诊时只能按颗算，无法换算成盒数">
              <TagIcon />
              未写明每{medication.packUnit}颗数
            </Badge>
          )}
        </div>
        <StrengthTabs strengths={strengths} value={medication.id} onChange={onPick} tone={tone} />
        <CardDescription className="grid gap-1.5">
          <span>
            {medication.packs.length > 1
              ? `${medication.packs.length} 个厂家：${medication.packs.map(packLabel).join("；")}`
              : [medication.brand, medication.perBox && `${fmtQty(medication.perBox)} 颗/${medication.packUnit}`].filter(Boolean).join(" · ") ||
                "未写厂家和每盒颗数"}
          </span>
          <TagBadges tags={medication.tags} />
        </CardDescription>
      </CardHeader>
      <CardContent className="grid gap-3 text-sm">
        {/* Not being taken: the status box says 已停药 / 未设规律; leftover pills still show. */}
        {taking && (
          <Row label="当前规律">
            {formatRegimen(status.current)}
            {notFromStock.length > 0 && (
              <span className={cn("text-xs", notFromStock.some((x) => x.missed) ? "text-amber-700 dark:text-amber-400" : "text-muted-foreground")}>
                今天：{notFromStock.map((x) => `${SLOT_LABEL[x.slot]} ${x.text}`).join("、")}
              </span>
            )}
            <button type="button" className="text-xs text-primary underline-offset-4 hover:underline" onClick={onMissed}>
              记漏服
            </button>
          </Row>
        )}
        {(taking || status.balanceNow > 0) && (
          <Row label="今日当前剩余">
            <span className="text-xl font-semibold">{fmtQty(status.balanceNow)} 颗</span>
            {multi ? <PackAmounts shares={shares} of="stock" /> : balanceNote && <span className="text-xs text-muted-foreground">{balanceNote}</span>}
            {!taking && (
              <button type="button" className="text-xs text-primary underline-offset-4 hover:underline" onClick={onTransfer}>
                转入储备
              </button>
            )}
          </Row>
        )}
        {box.pills > 0 && <BoxedRow medication={medication} box={box} stock={status.balanceNow} />}
        {boxMismatches.length > 0 && (
          <div className="grid gap-1 text-xs text-amber-700 dark:text-amber-400">
            {boxMismatches.map((x) => (
              <p key={`${x.boxId}-${x.start}`} className="flex items-start gap-1.5">
                <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
                药盒要重配：{mismatchText(x, today)}
              </p>
            ))}
            <button type="button" className="justify-self-start pl-5 text-primary underline-offset-4 hover:underline" onClick={() => onRefill(boxMismatches)}>
              去重配
            </button>
          </div>
        )}
        {hasRecords(status) && (
          <div className="grid gap-1.5 rounded-lg bg-muted/50 p-3">
            <div className="flex items-center justify-between gap-2">
              <span className="text-muted-foreground">能吃到</span>
              <StatusBadge conclusion={conclusion} />
            </div>
            {conclusion.detail && <p className={`text-right text-xs ${toneText[conclusion.tone]}`}>{conclusion.detail}</p>}
            {conclusion.extraNote && <p className="text-right text-xs text-muted-foreground">{conclusion.extraNote}</p>}
          </div>
        )}
        <Row label="药物储备">
          <span>{fmtQty(medication.reserve)} 颗</span>
          {multi ? <PackAmounts shares={shares} of="reserve" /> : reserveNote && <span className="text-xs text-muted-foreground">{reserveNote}</span>}
          {medication.reserve > 0 && (
            <span className="text-xs text-muted-foreground">{describeReserve(medication.reserve, status.current)}</span>
          )}
          {lastTake && (
            <span className="text-xs text-muted-foreground">
              最近服用 {fmtDate(lastTake.date)} {lastTake.timeOfDay && SLOT_NAME[lastTake.timeOfDay]} {fmtQty(-lastTake.delta)} 颗
            </span>
          )}
          {medication.reserve > 0 && (
            <button type="button" className="text-xs text-primary underline-offset-4 hover:underline" onClick={onTake}>
              服用
            </button>
          )}
        </Row>
        {next && taking && (
          <Row label={`下次就诊 ${fmtDate(next.date)}`}>
            {next.need === 0 ? (
              <span className="text-muted-foreground">无需开药</span>
            ) : (
              <>
                <b>需开 {next.packs !== null ? `${next.packs} ${medication.packUnit}` : `${fmtQty(next.need)} 颗`}</b>
                {next.packs !== null && <span className="text-xs text-muted-foreground">缺 {fmtQty(next.need)} 颗</span>}
              </>
            )}
          </Row>
        )}
        {status.plan.beforeFirst && (
          <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
            等不到下次就诊：就诊前还缺 {fmtQty(status.plan.beforeFirst.shortfall)} 颗
            {status.plan.beforeFirst.latestVisit ? `，最晚 ${fmtDate(status.plan.beforeFirst.latestVisit)} 就诊` : "，需提前加诊"}
          </p>
        )}
        {shortfall && (
          <p className="flex items-start gap-1.5 text-xs text-amber-700 dark:text-amber-400">
            <TriangleAlertIcon className="mt-px size-3.5 shrink-0" />
            {describeShortfall(shortfall)}
          </p>
        )}
      </CardContent>
      <CardFooter className="mt-auto grid grid-cols-2 gap-2">
        <Button size="sm" variant="outline" onClick={onSupply}>
          <PlusIcon />
          {taking ? "补药" : "补进储备"}
        </Button>
        <Button size="sm" variant="outline" onClick={onReserve} title="补进储备、取用到当前、丢弃或消耗（含服用）、盘点或把当前余量转入储备">
          <ArchiveIcon />
          管理储备
        </Button>
        <Button size="sm" variant="outline" onClick={onRegimen}>
          <SettingsIcon />
          改规律
        </Button>
        <Button size="sm" variant="secondary" onClick={onDetail}>
          <ChartSplineIcon />
          详情 / 曲线
        </Button>
      </CardFooter>
    </Card>
  );
}
