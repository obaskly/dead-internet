import { hourOfDay } from "../clock";
import { seeded } from "./layout";

/**
 * The people of Port Vesper who are not on the network: the woman who pours the coffee, the man who sells the bread. Residents know them by
 * name the way anyone knows the faces at the places they go; they are background, with no accounts, no turns and no relationships. Where one is
 * "on" is a seeded roll per place, day and half-day, so a resident at the bakery sees her at the counter on most mornings and not all of them.
 * Plain facts: nothing here asks a resident to do anything, and none of it touches the town's strange parts.
 */

export interface Local {
  id: string;
  name: string;
  place: string;
  /** what they do, after "who": "pours the coffee", "runs the till" */
  role: string;
  /** hours of the day (UTC) they are usually about */
  from: number;
  to: number;
}

export const LOCALS: Local[] = [
  { id: "nessa", name: "Nessa Holm", place: "grindhouse", role: "pours the coffee", from: 6.5, to: 15 },
  { id: "dorrit", name: "Dorrit Vance", place: "bakery", role: "serves at the counter", from: 5.5, to: 14 },
  { id: "ambrose", name: "Old Ambrose", place: "anchor", role: "pulls the pints", from: 16, to: 23.5 },
  { id: "pilar", name: "Pilar Mendes", place: "tacos", role: "works the griddle", from: 11, to: 22 },
  { id: "tobin", name: "Tobin Aske", place: "market", role: "keeps the fig stall", from: 8, to: 16 },
  { id: "marguerite", name: "Mrs Okafor-Lindt", place: "library", role: "stamps the books", from: 9, to: 18 },
  { id: "wilf", name: "Wilf Barrow", place: "park", role: "looks after the flowerbeds", from: 8, to: 15 },
  { id: "iseult", name: "Iseult Crane", place: "fade", role: "runs the front desk", from: 9, to: 19 },
  { id: "jonas", name: "Jonas Pell", place: "museum", role: "sits by the entrance with a ledger", from: 10, to: 17 },
  { id: "hattie", name: "Hattie Quill", place: "vets", role: "answers the phones", from: 8.5, to: 17 },
  { id: "rudo", name: "Rudo Falk", place: "hotel", role: "works the reception desk", from: 7, to: 22 },
  { id: "colm", name: "Colm Reardon", place: "bank", role: "sits at the enquiries desk", from: 9, to: 16.5 },
  { id: "verity", name: "Verity Ashdown", place: "chapel", role: "looks after the chapel", from: 9, to: 17 },
  { id: "hugh", name: "Hugh Marlowe", place: "cemetery", role: "keeps the grounds", from: 8, to: 15 },
  { id: "bram", name: "Bram Oyelaran", place: "playhouse", role: "opens the doors and tears the tickets", from: 15, to: 22 },
];

export function localsAt(place: string): Local[] {
  return LOCALS.filter((l) => l.place === place);
}

/** Is this person about at this moment? On shift in their hours, with a seeded day off now and then. */
export function localAbout(l: Local, nowSim: number): boolean {
  const h = hourOfDay(nowSim);
  if (h < l.from || h >= l.to) return false;
  const day = Math.floor(nowSim / 86_400_000);
  return seeded(`local:${l.id}:${day}`)() < 0.88;
}

/** Who is there now, as one sentence for somebody standing at that place; empty when nobody. */
export function localsLine(place: string, nowSim: number): string {
  const here = localsAt(place).filter((l) => localAbout(l, nowSim));
  if (!here.length) return "";
  return here.map((l) => `${l.name} is about, the one who ${l.role}.`).join(" ");
}

/** For the persona's town block: the faces at the places they go. */
export function localsFor(places: string[], placeName: (id: string) => string | undefined): string {
  const parts: string[] = [];
  for (const id of places) {
    const name = placeName(id);
    if (!name) continue;
    for (const l of localsAt(id)) parts.push(`${l.name}, who ${l.role} at ${name}`);
  }
  return parts.length ? `Faces you know around town: ${parts.join("; ")}.` : "";
}
