import type { DB } from "../db";
import { DAY, HOUR, hourOfDay } from "../clock";
import { temperatureFor, weatherFor } from "@/lib/weather";
import { ENCLOSED_SHAPES } from "@/lib/town";
import { seeded } from "../town/layout";
import { townContext, whereIs } from "../town/whereabouts";
import type { Character } from "../world/types";
import type { BodyFact } from "./body";

/**
 * What the weather did to a resident today. The sky is a pure function of the date (lib/weather.ts), the same one the 3D map draws, so a
 * resident who was out in the rain was out in the rain the visitor can see on the map. Plain statements about the day, and not everyone
 * notices everything: whether a given resident takes a given piece of weather in is a seeded roll per resident and day.
 */

export type WeatherFact = BodyFact;

/** Is this resident one of the people who takes this kind of weather in today? ~70%. */
function notices(c: Character, kind: string, day: number): boolean {
  return seeded(`wx-notice:${kind}:${c.id}:${day}`)() < 0.7;
}

/** Frost, a hot day, thick mist, the first sun after grey days. */
export function weatherFacts(c: Character, nowSim: number): WeatherFact[] {
  const out: WeatherFact[] = [];
  const day = Math.floor(nowSim / DAY);
  const hour = hourOfDay(nowSim);
  const wx = weatherFor(nowSim);
  const temp = temperatureFor(nowSim);

  if (hour >= 5 && hour < 11 && temp <= 0 && notices(c, "frost", day)) {
    out.push({ key: `frost:${day}`, text: "There is frost on everything this morning and the pavements are slippery.", memory: "There was frost on everything and the pavements were slippery.", mood: -0.02 });
  } else if (hour >= 11 && temp >= 26 && notices(c, "heat", day)) {
    out.push({ key: `heat:${day}`, text: "It is properly hot out, the kind of heat that makes everything slow.", memory: "It was properly hot, and everything moved slowly.", energy: -0.05 });
  }
  if (hour >= 5 && hour < 10 && wx.mist >= 0.5 && notices(c, "mist", day)) {
    out.push({ key: `mist:${day}`, text: "There is a thick mist this morning and you can hardly see the end of the street.", memory: "A thick mist sat on the town and you could hardly see the end of the street." });
  }
  // the first clear sky after three grey days
  if (hour >= 8 && hour < 18 && wx.cover < 0.35 && wx.rain === 0 && notices(c, "sun", day)) {
    const grey = [1, 2, 3].every((d) => weatherFor(nowSim - d * DAY).cover > 0.62);
    if (grey) out.push({ key: `sun:${day}`, text: "The sun is out for the first time in days.", memory: "The sun came out for the first time in days.", mood: 0.04, energy: 0.03 });
  }
  return out;
}

/** Caught out in the rain: they were outside, in the open, while it rained properly. Written once a day. */
export function rainExposure(db: DB, c: Character, nowSim: number): WeatherFact | null {
  const wx = weatherFor(nowSim);
  if (wx.rain < 0.3) return null;
  const ctx = townContext(db, nowSim);
  const w = whereIs(c, nowSim, ctx);
  if (w.doing !== "out") return null;
  const place = ctx.places.get(w.at);
  if (!place || ENCLOSED_SHAPES.includes(place.shape)) return null;
  const day = Math.floor(nowSim / DAY);
  if (!notices(c, "rain", day)) return null;
  return { key: `rain:${day}`, text: "It rained while you were out and you got wet through.", memory: `You were caught in the rain at ${place.name} and got wet through.`, mood: -0.04, energy: -0.03 };
}

export const WEATHER_WINDOW_MS = 3 * HOUR;
