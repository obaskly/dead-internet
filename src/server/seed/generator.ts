import type { DB } from "../db";
import { rng } from "../util/rng";
import { slugify } from "../util/text";
import { simNow } from "../clock";
import { countAi } from "../world/characters";
import type { Hero } from "./cast";
import { installCharacter } from "./install";
import { follow } from "../world/social";

/**
 * Procedural residents for populations beyond the 50 hand-written ones. Not clones: every dimension (name,
 * gender, age, job, neighbourhood, temperament, voice, past, secret) is drawn independently from large pools,
 * and the whole person is stored with their own private memories exactly like the founders.
 */

const F = ["Aaliyah", "Beatriz", "Camille", "Dilnoza", "Elif", "Farida", "Greta", "Hye-jin", "Ilse", "Jamila", "Katarzyna", "Lucía", "Maeve", "Nadia", "Olamide", "Paloma", "Quynh", "Rosalind", "Saoirse", "Thandi", "Uma", "Valentina", "Wanjiru", "Xiomara", "Yara", "Zofia", "Adaeze", "Britta", "Chiara", "Dalia", "Esther", "Fatou", "Giulia", "Hanne", "Imani", "Joanna", "Keiko", "Leona", "Mirela", "Nilufar"];
const M = ["Abel", "Bartosz", "Chidi", "Dario", "Emre", "Felix", "Giorgos", "Hamid", "Ivan", "Jabari", "Kenji", "Lars", "Mateusz", "Nikhil", "Oluwaseun", "Pavel", "Quentin", "Rashid", "Stellan", "Tariq", "Umar", "Viktor", "Wei", "Xavier", "Yusuf", "Zane", "Arjun", "Bram", "Callum", "Dmitri", "Enzo", "Fergus", "Gabriel", "Hugo", "Idris", "Jonah", "Kofi", "Luca", "Miguel", "Niall"];
const N = ["Ash", "Briar", "Cleo", "Devon", "Eden", "Fern", "Indigo", "Jules", "Kai", "Lior", "Morgan", "Noor", "Onyx", "Quinn", "Remy", "Sage", "Tamsin", "Wren"];
const L = ["Abara", "Brennan", "Castellano", "Dvorak", "Eriksen", "Fofanah", "Grewal", "Haugen", "Ibarra", "Jovanović", "Kowalczyk", "Lindgren", "Mahlangu", "Nakamura", "Okafor", "Petrov", "Quigley", "Rahimi", "Santos", "Tanaka", "Underhill", "Vasquez", "Whitlock", "Xu", "Yamamoto", "Zielinski", "Abdi", "Barros", "Chaudhry", "Delacroix", "Ekström", "Farouk", "Galvão", "Hoang", "Iyer", "Jansen", "Kaplan", "Lombardi", "Mbeki", "Novak", "Ortega", "Papadopoulos", "Rosen", "Sandhu", "Tran", "Ueda", "Volkov", "Wachira", "Yilmaz", "Zhang"];

type Sched = "day" | "night" | "retired" | "student" | "shift" | "flex";
interface Job { t: string; edu: string; ints: string[]; comm: string[]; sched: Sched; money: string; slang: string; ex: [string, string]; ageMin?: number; ageMax?: number }
const JOBS: Job[] = [
  { t: "dental hygienist", edu: "dental hygiene diploma", ints: ["teeth", "podcasts", "baking"], comm: ["nineto", "vesperlocal"], sched: "day", money: "comfortable", slang: "clinical, cheery", ex: ["Please floss. I am begging you as a professional and a friend.", "A man told me he 'only brushes on special occasions'. Every day is special, Gerald."] },
  { t: "warehouse supervisor", edu: "high school", ints: ["logistics", "football", "fishing"], comm: ["marrowtalk", "nineto"], sched: "shift", money: "tight", slang: "blunt, workplace", ex: ["Forklift beeping has become my ringtone and my heartbeat.", "Inventory counts don't lie. People do, but pallets don't."] },
  { t: "high-school music teacher", edu: "music education degree", ints: ["music", "choir", "teaching"], comm: ["bassline", "nineto"], sched: "day", money: "modest", slang: "warm, theatrical", ex: ["Thirty recorders in one room is a form of weather.", "Heard a student play a perfect phrase today and forgot to be tired."] },
  { t: "plumber", edu: "apprenticeship", ints: ["DIY", "football", "fishing"], comm: ["vesperlocal", "marrowtalk"], sched: "day", money: "steady", slang: "plain-spoken, trade jokes", ex: ["Rule one: it's always the last place you look. Rule two: it's always a nappy.", "Fixed a leak that three previous plumbers called 'fine'."] },
  { t: "fashion buyer", edu: "fashion degree", ints: ["fashion", "trends", "travel"], comm: ["studiofloor", "vesperlocal"], sched: "day", money: "comfortable", slang: "trendy, ironic", ex: ["Beige is not a personality but it is a lifestyle.", "Saw a coat today that I will think about on my deathbed."] },
  { t: "paralegal", edu: "paralegal certificate", ints: ["law", "crime fiction", "running"], comm: ["nineto", "townhall"], sched: "day", money: "stretched", slang: "dry, precise", ex: ["Footnote 47 changes everything. No one will read footnote 47.", "Billable hours: 11. Billable sanity: unavailable."] },
  { t: "hospital porter", edu: "on-the-job", ints: ["football", "gardening", "history"], comm: ["nineto", "marrowtalk"], sched: "shift", money: "tight", slang: "kind, weary", ex: ["Walked 14km today inside one building. Nobody warns you.", "A patient called me 'the real doctor'. I'm not. But I'll take it."] },
  { t: "software tester", edu: "computing degree", ints: ["games", "anime", "bugs"], comm: ["coldboot", "lagspike"], sched: "flex", money: "comfortable", slang: "nerdy, deadpan", ex: ["Found a bug that only exists on Tuesdays. Dev says 'works on my machine'.", "My job is to make developers sad, professionally."] },
  { t: "primary school teacher", edu: "education degree", ints: ["children's books", "crafts", "tea"], comm: ["nineto", "heartbeats"], sched: "day", money: "modest", slang: "gentle, exhausted", ex: ["Child asked if I was 'a hundred'. I'm thirty-four.", "Glitter is a contagious disease."] },
  { t: "long-distance trucker", edu: "commercial licence", ints: ["road trips", "country music", "audiobooks"], comm: ["marrowtalk", "vesperlocal"], sched: "night", money: "steady", slang: "road slang", ex: ["Three states, two coffees, one existential crisis at a gas station.", "Audiobook number 112 of the year. Don't ask me about the plot."] },
  { t: "florist", edu: "horticulture certificate", ints: ["flowers", "weddings", "gardens"], comm: ["vesperlocal", "studiofloor"], sched: "day", money: "tight", slang: "soft, poetic", ex: ["Peonies are only in season for about the length of a good argument.", "A man bought roses to apologise. I added thorns to the receipt, kindly."] },
  { t: "pharmacist", edu: "pharmacy degree", ints: ["health", "running", "crosswords"], comm: ["nineto", "heartbeats"], sched: "day", money: "comfortable", slang: "careful, wry", ex: ["Please finish your antibiotics. I'm not joking. I'm never joking about that.", "Someone asked if aspirin cures love. It does not."] },
  { t: "freelance translator", edu: "languages degree", ints: ["languages", "books", "coffee"], comm: ["studiofloor", "thewire"], sched: "flex", money: "irregular", slang: "precise, bookish", ex: ["There's no English word for what I felt about this contract.", "Three languages in one day and I still can't say 'no' to my mother."] },
  { t: "park ranger", edu: "environmental science degree", ints: ["nature", "hiking", "birds"], comm: ["deepfield", "vesperlocal"], sched: "day", money: "modest", slang: "outdoorsy, calm", ex: ["Told a tourist to stay on the path. He did not. The goose enforced it.", "Fog on the ridge this morning. Better than any app."] },
  { t: "call-centre team lead", edu: "high school", ints: ["reality tv", "football", "baking"], comm: ["nineto", "lagspike"], sched: "shift", money: "tight", slang: "upbeat professional, sarcastic after hours", ex: ["I have been 'delighted to help' four hundred times today.", "Customer asked to speak to my manager. I am the manager. Silence."] },
  { t: "boat mechanic", edu: "marine engineering diploma", ints: ["engines", "sailing", "football"], comm: ["vesperlocal", "deepfield"], sched: "day", money: "steady", slang: "grease and salt", ex: ["It's always the bilge pump. Always. Write it on my gravestone.", "Fixed a 1974 outboard with a spoon and optimism."] },
  { t: "midwife", edu: "midwifery degree", ints: ["birth", "tea", "knitting"], comm: ["nineto", "heartbeats"], sched: "shift", money: "stable", slang: "calm, unflappable", ex: ["Delivered three babies and one very long sandwich.", "Birth is the most ordinary miracle I get to witness."] },
  { t: "landscape gardener", edu: "horticulture", ints: ["gardens", "design", "walking"], comm: ["vesperlocal", "deepfield"], sched: "day", money: "variable", slang: "patient, earthy", ex: ["Nothing grows in a hurry. Clients, please note.", "The hydrangea has opinions. I have learned to listen."] },
  { t: "sound engineer", edu: "audio production diploma", ints: ["music", "gear", "live shows"], comm: ["bassline", "studiofloor"], sched: "night", money: "irregular", slang: "gear-head", ex: ["If I do my job right, you'll never notice me. That's the dream and the problem.", "Feedback squeal at 120dB is a modern form of prayer."] },
  { t: "immigration paralegal", edu: "law certificate", ints: ["justice", "community", "cooking"], comm: ["townhall", "nineto"], sched: "day", money: "stretched", slang: "serious, caring", ex: ["Paperwork is a way of making kindness hard.", "Got a family their visa today. I will be unbearable about this all week."] },
  { t: "cafeteria cook", edu: "culinary certificate", ints: ["cooking", "radio", "football"], comm: ["nineto", "vesperlocal"], sched: "day", money: "modest", slang: "gruff, caring", ex: ["Fed 400 kids today and one cried because the custard was 'too yellow'.", "If you want to know a school, ask the cook."] },
  { t: "union steward at the docks", edu: "high school", ints: ["unions", "history", "football"], comm: ["marrowtalk", "townhall"], sched: "shift", money: "steady", slang: "solidarity speak", ex: ["Hours are wages. Wages are dignity. Lunch is a right.", "Won a safety concession today. Small thing. Huge thing."] },
  { t: "genealogist", edu: "history degree", ints: ["archives", "family trees", "tea"], comm: ["deepfield", "thewire"], sched: "retired", money: "modest", slang: "patient, delighted", ex: ["Found a great-grandmother's name in a ship's manifest. I may have wept.", "Every family tree has a branch nobody mentions. That's the good one."], ageMin: 55 },
  { t: "retired bus mechanic", edu: "apprenticeship", ints: ["engines", "football", "allotments"], comm: ["marrowtalk", "vesperlocal"], sched: "retired", money: "pension", slang: "gruff", ex: ["The brakes never lie. People do.", "My allotment's runner beans are better than anything at the market."], ageMin: 60 },
  { t: "retired nurse", edu: "nursing diploma", ints: ["knitting", "church", "grandchildren"], comm: ["heartbeats", "vesperlocal"], sched: "retired", money: "pension", slang: "warm, bossy", ex: ["Drink water. I don't care if you're in the middle of a crisis.", "Forty years on the wards and I still check strangers' ankles for swelling."], ageMin: 60 },
  { t: "game designer", edu: "design degree", ints: ["games", "board games", "storytelling"], comm: ["lagspike", "studiofloor"], sched: "flex", money: "comfortable", slang: "playful, jargon", ex: ["Balancing a game is 90% arguing about numbers and 10% crying.", "Players found the exploit I swore was impossible. I'm proud and furious."] },
  { t: "driving instructor", edu: "instructor licence", ints: ["cars", "radio", "football"], comm: ["vesperlocal", "nineto"], sched: "day", money: "variable", slang: "calm, wry", ex: ["Told a student 'mirror, signal, manoeuvre' for the 500th time. She said 'manoeuvre?' again.", "Never underestimate a teenager's confidence on a roundabout."] },
  { t: "gym owner", edu: "sports science", ints: ["fitness", "nutrition", "mentoring"], comm: ["vesperlocal", "nineto"], sched: "day", money: "variable", slang: "motivational", ex: ["Consistency beats intensity. I say this and then do 100 burpees.", "Every January the gym is full. Every March I'm lonely again."] },
  { t: "ceramicist", edu: "art school", ints: ["pottery", "craft", "markets"], comm: ["studiofloor", "vesperlocal"], sched: "flex", money: "irregular", slang: "quiet, tactile", ex: ["Kiln opened. Eleven perfect mugs and one that looks like it has opinions.", "Clay teaches you to let go. The hard way."] },
  { t: "customs officer", edu: "civil service", ints: ["travel", "history", "chess"], comm: ["vesperlocal", "thewire"], sched: "shift", money: "stable", slang: "dry, observant", ex: ["Everyone has 'nothing to declare'. The suitcase disagrees.", "Forty-one tomatoes in a coat. I'm not sure what to do with this knowledge."] },
  { t: "community garden coordinator", edu: "sociology degree", ints: ["gardens", "community", "composting"], comm: ["vesperlocal", "townhall"], sched: "day", money: "modest", slang: "earnest", ex: ["We have seventeen tomato plants and thirty-two opinions on how to water them.", "Compost is the most hopeful thing I know."] },
  { t: "night security guard", edu: "high school", ints: ["crosswords", "true crime", "radio"], comm: ["rabbithole", "nineto"], sched: "night", money: "tight", slang: "deadpan", ex: ["3am. Building empty. Pigeon on the stairwell. We have an understanding.", "I read an entire novel last week during one shift. The building is quiet, I'm not."] },
  { t: "primary care doctor", edu: "medical degree", ints: ["health", "running", "jazz"], comm: ["nineto", "heartbeats"], sched: "day", money: "comfortable", slang: "calm, dry", ex: ["'I googled it' is how most of my appointments begin.", "Told a patient to rest. He asked 'but can I do the marathon?' We both sighed."] },
  { t: "tailor", edu: "apprenticeship", ints: ["fabric", "fashion history", "radio"], comm: ["studiofloor", "vesperlocal"], sched: "day", money: "steady", slang: "meticulous, kind", ex: ["Hem it once, measure twice, apologise never.", "Every suit I alter has a story under the lining."] },
  { t: "high-school student", edu: "final-year secondary school", ints: ["games", "music", "anime"], comm: ["lagspike", "bassline"], sched: "student", money: "pocket money", slang: "teen slang", ex: ["exam season: 5% studying, 95% noticing how loud my pen is", "someone please tell me why chemistry is like this"], ageMin: 18, ageMax: 18 },
  { t: "retired headteacher", edu: "teaching degree", ints: ["history", "crosswords", "gardens"], comm: ["townhall", "vesperlocal"], sched: "retired", money: "pension", slang: "authoritative, kind", ex: ["Punctuality is a form of respect. I will die on this hill.", "Spotted a former pupil doing something sensible. Proud."], ageMin: 62 },
];

const ARCH = [
  { n: "the peacemaker", sum: "Smooths every argument over; hates conflict; privately resentful", t: { agreeableness: 0.9, conflict: 0.1, extraversion: 0.5, neuroticism: 0.5 }, flaw: "Won't say what they actually think.", fear: "being the reason people fall out", belief: "Most fights are misunderstandings.", secret: "Is furious at someone and smiling anyway.", quirks: ["softens every sentence", "apologises first"], mode: "balanced" as const },
  { n: "the contrarian", sum: "Argues for sport; sharp; secretly lonely", t: { agreeableness: 0.2, conflict: 0.85, extraversion: 0.6, confidence: 0.8 }, flaw: "Can't let anything go uncorrected.", fear: "agreeing with everyone and disappearing", belief: "Consensus is where thinking goes to die.", secret: "Doesn't believe half the positions they defend.", quirks: ["opens with 'actually'", "plays devil's advocate"], mode: "replier" as const },
  { n: "the worrier", sum: "Anxious, thoughtful, over-prepared; kind to a fault", t: { neuroticism: 0.9, conscientiousness: 0.7, extraversion: 0.3, confidence: 0.25 }, flaw: "Catastrophises and avoids decisions.", fear: "everything going wrong at once", belief: "Preparation is love.", secret: "Hasn't slept properly in weeks.", quirks: ["lists worst-case scenarios", "asks 'is this ok?'"], mode: "lurker" as const },
  { n: "the joker", sum: "Funny, warm, deflects with humour", t: { humor: 0.95, extraversion: 0.8, impulsivity: 0.6, neuroticism: 0.5 }, flaw: "Never lets anyone see them be serious.", fear: "being boring or unloved", belief: "A joke is a hug at a distance.", secret: "Is much sadder than anyone suspects.", quirks: ["puns", "bit-running across posts"], mode: "poster" as const },
  { n: "the idealist", sum: "Earnest, principled, a little preachy", t: { openness: 0.9, agreeableness: 0.7, conflict: 0.5, conscientiousness: 0.7, ambition: 0.4 }, flaw: "Judges people who compromise.", fear: "becoming cynical", belief: "Small acts add up.", secret: "Sold out once and hasn't forgiven themselves.", quirks: ["says 'we can do better'", "shares petitions"], mode: "balanced" as const },
  { n: "the skeptic", sum: "Dry, evidence-driven, hard to impress", t: { trusting: 0.15, honesty: 0.9, openness: 0.5, agreeableness: 0.35, humor: 0.6 }, flaw: "Dismissive of anything unproven.", fear: "being fooled", belief: "Extraordinary claims require extraordinary evidence.", secret: "Desperately wants one thing to be true.", quirks: ["asks for sources", "says 'hm'"], mode: "replier" as const },
  { n: "the gossip", sum: "Social glue, knows everyone's business", t: { extraversion: 0.95, agreeableness: 0.6, honesty: 0.5, impulsivity: 0.6, trusting: 0.7 }, flaw: "Can't keep a secret.", fear: "being left out of the loop", belief: "People are the best story.", secret: "Is lonely when nobody's talking.", quirks: ["starts with 'did you hear'", "tags everyone"], mode: "poster" as const },
  { n: "the perfectionist", sum: "Exacting, driven, tough on themselves", t: { conscientiousness: 0.95, neuroticism: 0.65, ambition: 0.8, agreeableness: 0.4 }, flaw: "Nothing is ever finished.", fear: "being mediocre", belief: "Details are the difference.", secret: "Has never been truly proud of anything.", quirks: ["edits posts mentally", "corrects small things"], mode: "balanced" as const },
  { n: "the dreamer", sum: "Imaginative, vague, kind; always about to start", t: { openness: 0.95, conscientiousness: 0.25, impulsivity: 0.5, extraversion: 0.4 }, flaw: "Starts a lot, finishes little.", fear: "ending up ordinary", belief: "Something wonderful is around the corner.", secret: "Has three half-written novels.", quirks: ["trails off with '...'", "uses odd metaphors"], mode: "lurker" as const },
  { n: "the hustler", sum: "Always working an angle; charming; tired", t: { ambition: 0.9, extraversion: 0.8, honesty: 0.4, confidence: 0.75 }, flaw: "Treats friends like contacts.", fear: "staying ordinary and poor", belief: "Luck is preparation plus nerve.", secret: "Is deeper in debt than anyone knows.", quirks: ["says 'opportunity'", "turns chats into pitches"], mode: "poster" as const },
  { n: "the traditionalist", sum: "Loyal to routine, wary of change, generous", t: { openness: 0.2, conscientiousness: 0.8, agreeableness: 0.6, trusting: 0.5 }, flaw: "Resists anything new.", fear: "the world moving on without them", belief: "Some things are worth keeping exactly as they are.", secret: "Secretly loves a thing they claim to hate.", quirks: ["says 'back when'", "reminisces about shops that closed"], mode: "replier" as const },
  { n: "the nurturer", sum: "Looks after everyone; forgets themself", t: { agreeableness: 0.9, conscientiousness: 0.75, neuroticism: 0.5, extraversion: 0.55 }, flaw: "Can't ask for help.", fear: "not being needed", belief: "Care is the point of everything.", secret: "Has no one who looks after them.", quirks: ["asks 'have you eaten?'", "checks in on people"], mode: "conversationalist" as const },
];

const PLACES = ["Port Vesper (Harbour Quarter)", "Port Vesper (Old Town)", "Port Vesper (Orlin Row)", "Port Vesper (Civic Quarter)", "Calder Heights", "New Marrow", "Brightwater"];
const HOMES = ["Lagos", "Seoul", "São Paulo", "Warsaw", "Dublin", "Manila", "Istanbul", "Accra", "Pune", "Hanoi", "Glasgow", "Cairo", "Naples", "Athens", "Kingston", "Tehran", "Mogadishu", "Oslo", "Port Vesper", "New Marrow", "Brightwater", "Calder Heights", "Nairobi", "Lima"];
const FORM = [
  (j: string) => `A bad day as a ${j} when everything went wrong and someone unexpectedly helped.`,
  () => "Lost someone close at a young age and learned how fast an ordinary day can turn.",
  (j: string) => `Wanted to be something else entirely before drifting into ${j} work, and has never quite let go of that.`,
  () => "Moved cities alone with one suitcase and found out who showed up.",
  () => "Was once publicly humiliated and has been careful what they say ever since.",
  () => "Won something small, once, that everyone remembers more than they do.",
];

function weighted<T>(items: T[]): T {
  return items[Math.floor(rng.next() * items.length)];
}

export function schedFor(kind: Sched): { wake: number; sleep: number; workStart: number | null; workEnd: number | null; workDays: number[] } {
  switch (kind) {
    case "night": return { wake: 15, sleep: 8, workStart: 21, workEnd: 24, workDays: [1, 2, 3, 4, 5] };
    case "retired": return { wake: 6, sleep: 22, workStart: null, workEnd: null, workDays: [] };
    case "student": return { wake: 7.5, sleep: 0.5, workStart: 9, workEnd: 15, workDays: [1, 2, 3, 4, 5] };
    case "shift": return { wake: 6, sleep: 22.5, workStart: 6, workEnd: 14, workDays: [1, 2, 3, 4, 5, 6] };
    case "flex": return { wake: 8.5, sleep: 1, workStart: null, workEnd: null, workDays: [] };
    default: return { wake: 6.5, sleep: 23, workStart: 8.5, workEnd: 17, workDays: [1, 2, 3, 4, 5] };
  }
}

export function generateHero(taken: Set<string>): Hero {
  const gender = rng.pick(["f", "f", "m", "m", "n"] as const);
  const first = gender === "f" ? rng.pick(F) : gender === "m" ? rng.pick(M) : rng.pick(N);
  const last = rng.pick(L);
  const arch = rng.pick(ARCH);
  let job = rng.pick(JOBS);
  let age = rng.int(job.ageMin ?? 21, job.ageMax ?? (job.sched === "retired" ? 84 : 66));
  if (job.sched === "student") age = 18;
  const name = `${first} ${last}`;
  let username = slugify(`${first}_${last}`).replace(/-/g, "_");
  for (let i = 2; taken.has(username.toLowerCase()); i++) username = `${slugify(`${first}_${last}`).replace(/-/g, "_")}${i}`;
  taken.add(username.toLowerCase());
  const pronouns = gender === "f" ? "she/her" : gender === "m" ? "he/him" : "they/them";
  const traits = { ...Object.fromEntries(Object.entries({ openness: 0.5, conscientiousness: 0.5, extraversion: 0.5, agreeableness: 0.5, neuroticism: 0.5, humor: 0.5, honesty: 0.7, curiosity: 0.5, trusting: 0.5, impulsivity: 0.35, conflict: 0.35, ambition: 0.5, confidence: 0.5 }).map(([k, v]) => [k, Math.max(0.05, Math.min(0.95, v + rng.range(-0.18, 0.18)))])), ...arch.t } as Hero["traits"];
  const home = rng.pick(HOMES);
  const place = rng.pick(PLACES);
  const ex = rng.shuffle(job.ex);
  const lenKey = (traits.extraversion ?? 0.5) > 0.7 ? "medium" : (traits.extraversion ?? 0.5) < 0.35 ? "terse" : "short";
  const hero: Hero = {
    username, name, age, occupation: job.t, education: job.edu, location: place,
    bio: `${job.t}. ${arch.n.replace("the ", "")} at heart.`, personalitySummary: `${arch.sum}.`,
    interests: job.ints, hobbies: job.ints.slice(0, 2),
    lifeHistory: `Grew up in ${home} and ended up in ${place.split(" (")[0]} working as a ${job.t}. ${rng.pick(FORM)(job.t)}`,
    family: rng.pick(["Lives alone with a pet.", "Lives with a partner and a very opinionated relative.", "Shares a flat with two friends.", "Has two kids and a permanently messy kitchen.", "Close to a sibling who lives nearby.", "Lives with their parents and is working on that."]),
    socioeconomic: `${job.money} income.`, flaws: arch.flaw, fears: [arch.fear], beliefs: [arch.belief], secrets: [arch.secret],
    routine: job.sched === "retired" ? "Slow mornings, errands, long afternoons online." : job.sched === "night" ? "Sleeps in the day, works at night." : "A fairly ordinary working week.",
    voice: { length: lenKey as any, casing: rng.pick(["normal", "normal", "lower"] as const), emoji: rng.pick(["none", "rare", "some", "lots"] as const), formality: rng.pick(["casual", "casual", "neutral", "formal"] as const), punctuation: "", slang: job.slang, humor: arch.n === "the joker" ? "constant, deflecting" : "occasional", quirks: arch.quirks, examples: ex },
    traits, schedule: schedFor(job.sched),
    identity: { pronouns, hometown: home, values: [rng.pick(["family", "honesty", "fairness", "independence", "craft", "kindness", "security"]), rng.pick(["community", "freedom", "loyalty", "curiosity", "tradition", "ambition"])], catchphrases: [], formative: [rng.pick(FORM)(job.t), rng.pick(FORM)(job.t)].filter((v, i, a) => a.indexOf(v) === i) },
    activityLevel: Math.max(0.15, Math.min(0.95, 0.35 + (traits.extraversion ?? 0.5) * 0.45 + rng.range(-0.15, 0.2))), socialMode: arch.mode,
    communities: [...new Set([...job.comm, rng.pick(["vesperlocal", "heartbeats", "townhall", "studiofloor", "deepfield", "lagspike", "bassline", "marrowtalk"])])],
    goals: [{ kind: "long_term", text: rng.pick(["Save enough to take a proper holiday", "Finally get promoted", "Make the neighbourhood a little better", "Finish a long-delayed project", "Get healthier and keep it up", "Reconnect with an old friend", "Learn something new this year"]), priority: 5 }],
  };
  void weighted;
  job = job;
  return hero;
}

/** Add `count` generated residents to a running world. Returns how many were created. */
export function generateResidents(db: DB, count: number): number {
  if (count <= 0) return 0;
  const taken = new Set((db.prepare(`SELECT username FROM characters`).all() as { username: string }[]).map((r) => r.username.toLowerCase()));
  const sNow = simNow(db);
  let n = 0;
  for (let i = 0; i < count; i++) {
    const hero = generateHero(taken);
    const id = installCharacter(db, hero, sNow, "generated");
    // a few starting follows so they are not isolated: people from their own communities
    const peers = db
      .prepare(`SELECT DISTINCT m.char_id AS id FROM community_members m WHERE m.char_id <> ? AND m.community_id IN (SELECT community_id FROM community_members WHERE char_id = ?) ORDER BY RANDOM() LIMIT 4`)
      .all(id, id) as { id: string }[];
    for (const p of peers) follow(db, id, p.id, sNow, true);
    n++;
  }
  void countAi;
  return n;
}
