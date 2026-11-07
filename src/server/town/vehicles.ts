import type { Ride } from "@/lib/town";
import { seeded } from "./geometry";

/**
 * How each resident gets about. A fact of who they are, the same for ever: some have a car, some a motorbike, some a bicycle, and some
 * nothing, who walk and take the bus. Stateless (a function of the resident), so the 3D map, the resident's own sheet and the tests agree.
 * Whether somebody is out driving right now is decided in `whereabouts.ts`, from the same clock and the same schedule as everything else.
 */

export interface RideSubject {
  id: string;
  age: number;
  occupation: string;
}

/** Jobs where a car is simply part of the day. */
const DRIVES = /driver|courier|delivery|taxi|cab|plumber|electrician|contractor|mechanic|carpenter|builder|paramedic|nurse|realtor|salesperson|surveyor|inspector|vet\b/i;
/** Jobs and lives that lean towards a bicycle. */
const CYCLES = /student|barista|cyclist|intern|apprentice|artist|illustrator|musician|librarian|teacher/i;

/** car 38%, motorbike 10%, bicycle 22%, nothing 30%; shifted by age and by what they do for a living. */
export function rideOf(c: RideSubject): Ride {
  const r = seeded(`ride:${c.id}`)();
  if (DRIVES.test(c.occupation) && r < 0.7) return "car";
  if (c.age >= 78) return r < 0.35 ? "car" : "none";
  if (c.age < 24) return r < 0.2 ? "car" : r < 0.55 ? "bike" : r < 0.65 ? "moto" : "none";
  if (CYCLES.test(c.occupation) && r < 0.4) return "bike";
  if (r < 0.38) return "car";
  if (r < 0.48) return "moto";
  if (r < 0.7) return "bike";
  return "none";
}

/** A line about it for the resident's own sheet: a plain fact, no instruction. */
export function rideLine(ride: Ride): string {
  switch (ride) {
    case "car":
      return "You have a car, and you use it for anything further than a few streets.";
    case "moto":
      return "You ride a motorbike, and you like it more than you let on.";
    case "bike":
      return "You get about on a bicycle.";
    default:
      return "You don't have a vehicle of your own: you walk, and you take the bus when it is far.";
  }
}

/** The sentence for a resident who is out with no destination. */
export function roamLine(ride: Ride): string {
  if (ride === "car") return "You are out in your car with nowhere in particular to be.";
  if (ride === "moto") return "You are out on your motorbike with nowhere in particular to be.";
  return "You are out on your bicycle with nowhere in particular to be.";
}

export const ROAM_MS = 28 * 60_000;
