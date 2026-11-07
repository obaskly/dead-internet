/**
 * The children already written into residents' sheets, as rows the town can draw beside them, plus the two big events ahead: a baby on
 * the way and a wedding. Once per world (flag `kin.v1`), by the worker at start; a parent who is not in this world is skipped, so a
 * smaller test world simply gets fewer. Nothing here is told to anyone as an instruction: the parent's sheet already says "two kids", and
 * the pregnancy and wedding reach the residents as plain facts (`kinLines`, an invitation memory, then the gathering itself).
 */
import type { DB } from "../db";
import { tx } from "../db";
import { DAY, HOUR, simNow } from "../clock";
import { getFlag, setFlag } from "../settings";
import { createGathering } from "../town/gatherings";
import { neighboursOf } from "../town/homes";
import { workGroups } from "../town/workmates";
import { clearTownContext, townContext } from "../town/whereabouts";
import { addMemory } from "../world/memory";

export const KIN_VERSION = "kin.v1";

type G = "f" | "m";
interface Kid { name: string; gender: G; age: number; weekends?: boolean }

/** Years of age; a baby under one is given as a fraction. */
const KIDS: Record<string, Kid[]> = {
  mhale_ledger: [{ name: "Mira", gender: "f", age: 12, weekends: true }],
  rafa_moves: [{ name: "Luz", gender: "f", age: 7 }],
  chem_okonkwo: [{ name: "Ngozi", gender: "f", age: 14 }, { name: "Adaeze", gender: "f", age: 11 }],
  leila_h: [{ name: "Sami", gender: "m", age: 9 }, { name: "Noor", gender: "f", age: 6 }],
  defender_amara: [{ name: "Jonah", gender: "m", age: 9 }],
  oscar_giving: [{ name: "Tilly", gender: "f", age: 2 }],
  tunde_coach: [{ name: "Ada", gender: "f", age: 0.67 }],
  vet_theo: [{ name: "Elio", gender: "m", age: 15 }, { name: "Mina", gender: "f", age: 13 }],
  vik_d: [{ name: "Rhea", gender: "f", age: 16 }, { name: "Dev", gender: "m", age: 14 }],
  noku_radio: [{ name: "Kofi", gender: "m", age: 15 }, { name: "Kwame", gender: "m", age: 13 }],
  tacos_sergio: [{ name: "Lucia", gender: "f", age: 10 }, { name: "Diego", gender: "m", age: 8 }, { name: "Rosa", gender: "f", age: 5 }],
  barber_deshawn: [{ name: "Jaylen", gender: "m", age: 12 }, { name: "Imani", gender: "f", age: 7 }],
};

export interface KinResult { applied: boolean; kids: number; pregnancies: number; weddings: number }

export function applyKin(db: DB, o: { force?: boolean; now?: number } = {}): KinResult {
  if (!o.force && getFlag(db, KIN_VERSION)) return { applied: false, kids: 0, pregnancies: 0, weddings: 0 };
  const now = o.now ?? simNow(db);
  clearTownContext();
  const ctx = townContext(db);
  const out: KinResult = { applied: true, kids: 0, pregnancies: 0, weddings: 0 };
  tx(db, () => {
    const put = db.prepare(`INSERT OR IGNORE INTO kin (id, parent_id, name, gender, born_sim, weekends, source, announced) VALUES (?,?,?,?,?,?,?,?)`);
    for (const [username, kids] of Object.entries(KIDS)) {
      const p = ctx.byName.get(username);
      if (!p) continue;
      for (const k of kids) if (put.run(`kin_${username}_${k.name.toLowerCase()}`, p.id, k.name, k.gender, Math.round(now - k.age * 365.25 * DAY), k.weekends ? 1 : 0, "family", 1).changes) out.kids++;
    }

    // a baby due in about nine weeks: Lucca's partner Marta is expecting
    const lucca = ctx.byName.get("arch_lucca");
    if (lucca && put.run("kin_arch_lucca_baby", lucca.id, "Bianca", "f", now + 9 * 7 * DAY, 0, "pregnancy:Marta", 0).changes) {
      out.pregnancies++;
      addMemory(db, { charId: lucca.id, kind: "episodic", content: "Marta told you she is pregnant. You sat on the kitchen floor for a while, and you have been drawing nurseries on the backs of site plans ever since.", importance: 9, valence: 0.9, intensity: 0.8, source: "witnessed", simTime: now - 20 * DAY });
    }

    // a wedding about three weeks out: Marisol and Mateo, ceremony at the chapel, reception at the hotel
    const bride = ctx.byName.get("pastry_marisol");
    if (bride) {
      const day = Math.floor(now / DAY) + 21;
      const guests = new Set<string>([bride.id]);
      for (const group of workGroups(ctx).values()) if (group.some((g) => g.id === bride.id)) for (const g of group) guests.add(g.id);
      for (const n of neighboursOf(ctx.layout, bride.username).slice(0, 3)) { const o2 = ctx.byName.get(n.username); if (o2) guests.add(o2.id); }
      for (const u of ["leila_h", "rosa_bakery", "amir_frames"]) { const g = ctx.byName.get(u); if (g) guests.add(g.id); }
      const ids = [...guests].filter((id) => ctx.chars.find((c) => c.id === id && !c.isDormant));
      const title = "Marisol and Mateo's wedding";
      const made = createGathering(db, { kind: "wedding", place: "chapel", title, startSim: day * DAY + 14 * HOUR, endSim: day * DAY + 15 * HOUR, ref: "marisol", guests: ids });
      createGathering(db, { kind: "reception", place: "hotel", title: "the reception at the Harbourview Hotel", startSim: day * DAY + 15 * HOUR + 30 * 60_000, endSim: day * DAY + 19 * HOUR, ref: "marisol", guests: ids });
      if (made) {
        out.weddings++;
        for (const id of ids) {
          const isBride = id === bride.id;
          addMemory(db, { charId: id, kind: "episodic", content: isBride ? "The wedding is set: the chapel at two, then the reception at the hotel. The kitchen team has promised to make the cake, which is its own kind of stress." : "You are invited to Marisol and Mateo's wedding, at the chapel at two o'clock, with the reception afterwards at the Harbourview Hotel.", importance: isBride ? 8 : 4, valence: 0.7, intensity: 0.5, source: "witnessed", simTime: now - 6 * DAY });
        }
      }
    }
  });
  setFlag(db, KIN_VERSION, "1");
  return out;
}
