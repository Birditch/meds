import { connection } from "next/server";
import { isValidISODate, wallClock } from "@/lib/meds/dates";
import { finalDose, momentAt } from "@/lib/meds/simulate";
import { reserveEstimate, statusOf } from "@/lib/meds/format";
import { inBox } from "@/lib/meds/pill-box";
import { listMedications, listPillBoxes, listStays, listVisits } from "@/lib/meds/repo";
import { scheduleVisits } from "@/lib/meds/visits";

/**
 * JSON export of all data plus the server-side projection — computed by the same pure
 * simulation the browser runs. Defaults to now in Beijing time;
 * `?today=YYYY-MM-DD&minutes=N` (minute of the day) evaluates another moment.
 */
export async function GET(request: Request) {
  await connection();
  const url = new URL(request.url);
  const clock = wallClock();
  const today = url.searchParams.get("today") ?? clock.date;
  const minutes = Number(url.searchParams.get("minutes") ?? clock.minutes);
  if (!isValidISODate(today) || !Number.isInteger(minutes) || minutes < 0 || minutes >= 1440) {
    return Response.json({ error: "bad today/minutes" }, { status: 400 });
  }
  const now = momentAt(today, minutes);

  const [records, visits, stays, pillBoxes] = await Promise.all([listMedications(), listVisits(), listStays(), listPillBoxes()]);
  const schedule = scheduleVisits(visits, now.date);
  const pauses = stays.map((s) => ({ start: s.startDate, end: s.endDate }));
  const medications = records.map(({ searchKeys, ...m }) => {
    void searchKeys; // a client-side search aid, not data
    const s = statusOf(m, now, schedule, pauses);
    return {
      ...m,
      projection: {
        currentRegimen: s.current,
        balanceNow: s.balanceNow,
        inPillBox: inBox(pillBoxes, m.id, now),
        outcome: s.sim.outcome,
        finalDose: finalDose(s.sim.outcome),
        conclusion: s.conclusion,
        shortfall: s.shortfall,
        visitPlan: s.plan,
        reserve: reserveEstimate(m.reserve, s.current),
      },
    };
  });
  return Response.json({ now, visits, hospitalStays: stays, pillBoxes, medications }, { headers: { "cache-control": "no-store" } });
}
