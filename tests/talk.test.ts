/**
 * Residents talk like people typing on a phone: a "hey" gets a hello back, not a wellbeing check and a report on the fog. These pin the
 * prompt text that does it, and scan every new line for the words no resident may be handed.
 */
import { describe, expect, it } from "vitest";
import { setRng } from "@/server/util/rng";
import type { DB } from "@/server/db";
import { SHARED_RULES } from "@/server/agents/persona";
import { LENGTH_HINT, RUMOUR_PLACES, chatHint, rumourImpulse } from "@/server/agents/style";
import { SCENE_RULES } from "@/server/agents/scene";
import { buildContext } from "@/server/agents/context";
import { whereYouAre } from "@/server/town/knowledge";
import { ensureHomes } from "@/server/town/homes";
import { sendMessage } from "@/server/world/social";
import { registerUser } from "@/server/auth";
import { getCharacter } from "@/server/world/characters";
import { blankDb, idOf } from "./helpers";

const MACHINE = /\b(a\.?i\.?|bots?|robots?|program(me)?s?|simulat\w*|models?|prompts?|servers?|code|machines?|algorithm\w*|language model|chatbot|assistant|tokens?|api)\b/i;
const STRANGE = /\b(walls?|bricked|boats?|ferr(y|ies)|lighthouse|ships?)\b/i;
const block = SHARED_RULES.slice(SHARED_RULES.indexOf("YOU ARE TYPING ON YOUR PHONE"), SHARED_RULES.indexOf("STAYING DECENT"));

describe("how residents are told to talk", () => {
  it("has the plain-talk section, between the online-talk rules and the decency rule", () => {
    expect(block.length).toBeGreaterThan(400);
    for (const must of [/Plain words/, /Don't be clever at people/, /A greeting gets a greeting back/, /just your surroundings, not news/, /wellbeing as a reflex/]) expect(block).toMatch(must);
    expect(SHARED_RULES).toMatch(/STAYING DECENT\n- You can be provocative/);
  });
  it("names no machine and none of the town's odd corners, in any of the new lines", () => {
    const lines = [block, chatHint("hey"), chatHint("what do you do for work then"), chatHint("x ".repeat(30)), rumourImpulse(), rumourImpulse({ handle: "leila_h" }), ...RUMOUR_PLACES.map((p) => rumourImpulse({ place: p }))];
    for (const l of lines) {
      expect(l).not.toMatch(MACHINE);
      expect(l).not.toMatch(STRANGE);
      expect(l).not.toMatch(/dead (world|internet)/i);
    }
    const sceneLine = SCENE_RULES.split("\n").find((l) => l.includes("overheard chat"))!;
    expect(sceneLine).not.toMatch(MACHINE);
    expect(sceneLine).not.toMatch(STRANGE);
  });
  it("hands out no ready-made greeting to copy (fifty residents would all send it)", () => {
    expect(block).not.toMatch(/what's up/i);
    expect(chatHint("hey")).not.toMatch(/"[^"]+"/);
  });
});

describe("a private chat is answered at the size of what was sent", () => {
  it("one word in, a word or a few back", () => {
    expect(chatHint("hey")).toMatch(/one word/);
    expect(chatHint("hey")).toMatch(/under 30 characters/);
    expect(chatHint("you around?")).toMatch(/a couple of words/);
    expect(chatHint("what do you do for work?")).toMatch(/one short line/);
    expect(chatHint("so I was walking past the bakery this morning and I saw the strangest thing, do you know what happened there")).toMatch(/shorter than their message/);
    for (const t of ["hey", "what do you do for work?"]) expect(chatHint(t)).toMatch(/nothing about the weather, where you are or what you're doing unless they asked/);
  });
  const prompt = (db: DB, who: string) => buildContext(db, idOf(db, who), { reason: "own rhythm", triggerEventId: null, priority: 60 })!.prompt;
  it("a visitor's waiting message replaces the usual length nudge in the prompt", () => {
    const db = blankDb();
    setRng({ next: () => 0.99 });
    const { viewer } = registerUser(db, { username: "talk_tester", password: "A-long-enough-pass-1", name: "Sam" });
    expect(prompt(db, "priya_r")).not.toContain("This is a private chat");
    sendMessage(db, { fromId: idOf(db, viewer.username), toId: idOf(db, "priya_r"), text: "hey", delayMs: 0 });
    const p = prompt(db, "priya_r");
    expect(p).toContain(`HOW THIS ONE SHOULD COME OUT: ${chatHint("hey")}`);
    for (const h of Object.values(LENGTH_HINT)) expect(p).not.toContain(h);
  });
});

describe("the weather is not in every prompt", () => {
  it("someone who is out of doors is told about it on a minority of turns", () => {
    const db = blankDb();
    ensureHomes(db);
    const people = db.prepare(`SELECT id FROM characters WHERE kind='ai'`).all() as { id: string }[];
    let out = 0;
    let withWeather = 0;
    const t0 = Date.UTC(2026, 10, 2, 6);
    for (let step = 0; step < 14 * 12; step++) {
      const t = t0 + step * 2 * 3600e3;
      for (const p of people.slice(0, 25)) {
        const line = whereYouAre(db, getCharacter(db, p.id)!, t);
        if (!line) continue;
        out++;
        if (/The weather/.test(line)) withWeather++;
      }
    }
    expect(out).toBeGreaterThan(500);
    expect(withWeather / out).toBeLessThan(0.3);
  });
});

describe("the gossip a resident is handed to start", () => {
  it("is a plain task about a named resident or an ordinary place, with the action spelled out", () => {
    const a = rumourImpulse({ handle: "leila_h" });
    expect(a).toMatch(/about @leila_h/);
    expect(a).toMatch(/set action plant_rumour/);
    expect(a).toMatch(/naming them as @leila_h/);
    expect(rumourImpulse({ place: "the bakery" })).toMatch(/about the bakery/);
    for (const l of [a, rumourImpulse()]) {
      expect(l).toMatch(/never cruel/);
      expect(l).toMatch(/never about whether anyone is real/);
      expect(l).not.toMatch(/you could|if you feel like/i); // a possibility is never acted on
    }
  });
});
