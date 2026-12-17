import "server-only";

import { connection } from "next/server";
import { wallClock } from "./dates";
import { listMedications, listPillBoxes, listStays, listVisits } from "./repo";

/** Everything a page shows, read per request (the data changes with every record). */
export async function loadMeds() {
  await connection();
  const [medications, visits, stays, boxes] = await Promise.all([listMedications(), listVisits(), listStays(), listPillBoxes()]);
  return { medications, visits, stays, boxes, serverClock: wallClock() };
}
