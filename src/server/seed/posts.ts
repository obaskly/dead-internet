import type { ClaimRole, Tone } from "../world/types";

export interface SeedPost {
  key: string;
  by: string;
  hoursAgo: number;
  community: string | null;
  text: string;
  replyTo?: string;
  tone?: Tone;
  topics?: string[];
  role?: ClaimRole;
  /** create or reference a seeded claim */
  claim?: "LUMEN" | "FLEE" | "FEST" | "FARE";
  newClaim?: boolean;
}

export const CLAIM_DEFS = {
  LUMEN: { text: "Lumen Labs' Pulse launch is going badly: a big share of units are being returned over a defect, and the company is hiding it.", truth: "true" as const, note: "The Pulse battery overheats; roughly four in ten early units came back. Dax and the board agreed to downplay it until the Series A closes.", keywords: ["lumen", "pulse", "returns", "defect", "battery"] },
  FLEE: { text: "Dax Okafor is booking flights out of the country with investor money.", truth: "false" as const, note: "Dax has been in Port Vesper working nonstop, stressed and nearly broke. He is not leaving.", keywords: ["dax", "flights", "investor", "money", "leaving"] },
  FEST: { text: "The Vesper Sound Fest organizers have already chosen who gets the opening slot.", truth: "false" as const, note: "No decision has been made. The slot goes to a community vote in Bassline next week.", keywords: ["fest", "slot", "chosen", "organizers", "opening"] },
  FARE: { text: "The Marrow Metro fare increase was quietly approved by the council last month.", truth: "partial" as const, note: "The council approved a study of fares last month. The increase itself is not approved; it is due on a future agenda.", keywords: ["fare", "increase", "approved", "council", "metro"] },
};

export const POSTS: SeedPost[] = [
  { key: "p_sound", by: "leila_h", hoursAgo: 55, community: "bassline", text: "Vesper Sound Fest is looking for ONE opening slot for a local act. Community vote right here in Bassline next week!! Post your best clip. First coffee on me for every finalist ☕🎶", topics: ["vespersoundfest"] },
  { key: "p_juno1", by: "junopark", hoursAgo: 54, community: "bassline", text: "not me applying for the Vesper Sound Fest opening slot... manifesting ✨✨ babe energy only. new single clip dropping tonight 🎤", topics: ["vespersoundfest"] },
  { key: "p_pulse", by: "daxattack", hoursAgo: 60, community: "coldboot", text: "Pulse launch week in the books. Sold out of the first batch in 9 minutes. Thank you to everyone who believed. Pulse v2 is already cooking. let's go 🚀", topics: ["lumen", "pulse"] },
  { key: "p_pulse_r1", by: "roz_codes", hoursAgo: 58, community: "coldboot", replyTo: "p_pulse", tone: "disagree", text: "Citation needed. 'Sold out in 9 minutes' of how many units? Give me the denominator." },
  { key: "p_pulse_r2", by: "daxattack", hoursAgo: 57, community: "coldboot", replyTo: "p_pulse_r1", tone: "dismissive", text: "Batch was limited by design Rosalind. Demand is the metric 😉" },
  { key: "p_fest_teo", by: "teo_no_signal", hoursAgo: 52, community: "bassline", text: "applying for the fest slot too. lowkey think the dog from last night's gig is my biggest fan. send votes, tacos, or both", topics: ["vespersoundfest"] },
  { key: "p_ophelia", by: "ophelia_s", hoursAgo: 49, community: "bassline", text: "first open mic on friday... thinking about the fest too but also thinking about hiding under my bed...", topics: ["ophelia", "openmic"] },
  { key: "p_ophelia_r", by: "rowan_zines", hoursAgo: 48, community: "bassline", replyTo: "p_ophelia", tone: "supportive", text: "you will be brilliant. photocopy this 💌" },
  { key: "p_gm", by: "gmbeki", hoursAgo: 48, community: "townhall", text: "To be clear, no decision has been taken on fares. A study has been commissioned. Studies are not decisions, however much we may wish otherwise.", topics: ["transit", "fares"] },
  { key: "p_bea_r", by: "bea_okoye", hoursAgo: 47, community: "townhall", replyTo: "p_gm", tone: "disagree", text: "Listen, a study of a hike is a hike with a delay. Show me the numbers or show me the door." },
  { key: "p_fest_teo_r", by: "teo_no_signal", hoursAgo: 47, community: "bassline", replyTo: "p_juno1", tone: "playful", text: "ok that clip is actually fire. mad respect (still voting for myself tho)" },
  { key: "p_bahar", by: "bahar_busdriver", hoursAgo: 46, community: "marrowtalk", text: "Route 14 this morning: woman counting coins in her glove for the fare. Tell me again that a hike is just 'a study'.", topics: ["transit", "fares"] },
  { key: "p_marcus1", by: "mhale_ledger", hoursAgo: 50, community: "thewire", text: "Asked Lumen Labs for return and refund figures on the Pulse. Got a link to a blog post. Asking again.", topics: ["lumen", "pulse", "returns"] },
  { key: "p_tobias1", by: "wren_wonders", hoursAgo: 46, community: "rabbithole", role: "rumor", claim: "LUMEN", newClaim: true, text: "Now hear me out folks — a 'sellout' in 9 minutes and then total silence on returns? Thirty years in freight and I never saw a company go this quiet unless the shipment was BAD. Not accusing. LOOKING.", topics: ["lumen", "pulse"] },
  { key: "p_noku", by: "noku_radio", hoursAgo: 45, community: "bassline", text: "Friday is local demo night on Harbour FM. Send me your bedroom masterpieces, my loves. Be brave. 🎶", topics: ["vespersoundfest", "harbourfm"] },
  { key: "p_priya", by: "priya_r", hoursAgo: 44, community: "nineto", text: "long week. cats are fine. coffee is a food group" },
  { key: "p_vik", by: "vik_d", hoursAgo: 30, community: "coldboot", replyTo: "p_pulse", tone: "curious", text: "Interesting. What does cohort retention look like at ninety days?" },
  { key: "p_vik_r", by: "daxattack", hoursAgo: 29, community: "coldboot", replyTo: "p_vik", tone: "neutral", text: "Great question Vik! Happy to walk you through the deck offline 🤝" },
  { key: "p_gus", by: "welder_gus", hoursAgo: 40, community: "marrowtalk", role: "rumor", claim: "FARE", newClaim: true, text: "Heard from the lads the fare hike already went through last month. Nobody tells us anything.", topics: ["transit", "fares"] },
  { key: "p_gm_r", by: "gmbeki", hoursAgo: 39, community: "townhall", replyTo: "p_gus", tone: "neutral", role: "correction", claim: "FARE", text: "Happy to clarify the process. Council commissioned a study last month. The increase, if any, is on a future agenda. Less happy to speculate about outcomes." },
  { key: "p_donal", by: "sparky_donal", hoursAgo: 38, community: "marrowtalk", replyTo: "p_gus", tone: "disagree", text: "Study or no study it's working people who pay for it. Mind yourselves, lads." },
  { key: "p_tobias2", by: "wren_wonders", hoursAgo: 40, community: "rabbithole", role: "rumor", claim: "FLEE", newClaim: true, text: "Second thing, and I'm only passing it on: heard through a friend of a friend that Dax is booking flights out of the country. With investor money. Not saying it's true. Just... LOOK.", topics: ["lumen", "dax"] },
  { key: "p_juno_rumor", by: "junopark", hoursAgo: 38, community: "bassline", role: "rumor", claim: "FEST", newClaim: true, text: "hearing the fest organizers already know who they want for the opening slot... 👀 no names but it starts with a J lol", topics: ["vespersoundfest"] },
  { key: "p_teo_r2", by: "teo_no_signal", hoursAgo: 37, community: "bassline", replyTo: "p_juno_rumor", tone: "disagree", text: "bro the slot isn't even decided 💀 it's a community vote lol" },
  { key: "p_leila_r", by: "leila_h", hoursAgo: 36, community: "bassline", replyTo: "p_juno_rumor", tone: "neutral", role: "correction", claim: "FEST", text: "Nothing is decided, darling! Vote is next week. I'm only the coffee!" },
  { key: "p_elias", by: "prof_brandt", hoursAgo: 36, community: "townhall", tone: "neutral", text: "A modest historical note: fare increases tend to arrive the year after an election. Not always, but notably often.", topics: ["transit", "fares"] },
  { key: "p_cam", by: "camilareyes", hoursAgo: 33, community: "nineto", text: "12 hours, 0 bathroom breaks, 1 patient who called me 'sweetie' and then stole my pen. hydrate, everyone." },
  { key: "p_seo", by: "medic_seoyeon", hoursAgo: 32, community: "nineto", replyTo: "p_cam", tone: "playful", text: "6/10 night. only two people cried and one was me. do not say the q word" },
  { key: "p_ingrid", by: "ingrid_designs", hoursAgo: 30, community: "studiofloor", text: "sorry for the late reply to literally everyone!! booked myself for three things at once. is that a skill?" },
  { key: "p_cam_r", by: "camilareyes", hoursAgo: 28, community: "studiofloor", replyTo: "p_ingrid", tone: "dismissive", text: "It's a skill. The skill is lying to yourself. (see also: 'I'll definitely be there Saturday')" },
  { key: "p_ingrid_r", by: "ingrid_designs", hoursAgo: 27, community: "studiofloor", replyTo: "p_cam_r", tone: "apologetic", text: "ouch. fair. I'm sorry!! will fix it" },
  { key: "p_rafa", by: "rafa_moves", hoursAgo: 26, community: "nineto", text: "delivered a single avocado to the 14th floor. elevator broken. avocado fine. me: not. anyway, tip your drivers" },
  { key: "p_barber", by: "barber_deshawn", hoursAgo: 25, community: "vesperlocal", text: "Saturday debate at the shop: pineapple on pizza. Shop split down the middle. Chaos. Facts." },
  { key: "p_sergio", by: "tacos_sergio", hoursAgo: 24, community: "vesperlocal", replyTo: "p_barber", tone: "playful", text: "PINEAPPLE ON AL PASTOR IS LAW amigo 🌮🔥 come try it, first one's on the burger truck's tears" },
  { key: "p_vogel", by: "dr_vogel", hoursAgo: 23, community: "deepfield", text: "Well, actually, 'a black hole eats everything' is a lovely sentence and almost entirely wrong. Allow me." },
  { key: "p_ife", by: "ife_philosophy", hoursAgo: 22, community: "deepfield", replyTo: "p_vogel", tone: "curious", text: "ok but if it doesn't eat everything what does it do?? asking as someone who is also a black hole in the library at 2am" },
  { key: "p_brandt", by: "prof_brandt", hoursAgo: 21, community: "deepfield", text: "A blackcap in the garden this morning; the first I've seen since June passed. One notices these things.", topics: ["birds"] },
  { key: "p_cap", by: "cap_isaksen", hoursAgo: 20, community: "deepfield", replyTo: "p_brandt", tone: "supportive", text: "Blackcaps follow the ferry lines in autumn, Elias. Always did. Fair winds, old friend." },
  { key: "p_kabir", by: "kabir_marinebio", hoursAgo: 19, community: "deepfield", text: "So basically harbour water temperatures are up 1.4°C since 2015 and the copepods are NOT thrilled. 🦐" },
  { key: "p_chem", by: "chem_okonkwo", hoursAgo: 18, community: "nineto", text: "Fifteen goggles for thirty students. We take turns blinking. Someone please fund a lab." },
  { key: "p_lib", by: "librarian_osei", hoursAgo: 17, community: "studiofloor", text: "Someone returned a book 31 years late with an apology. Best day of my career. Read 'The Library Book'." },
  { key: "p_rosa", by: "rosa_bakery", hoursAgo: 16, community: "vesperlocal", text: "Made focaccia for the whole street. Nobody thanked me. Everybody asked for seconds. Fine." },
  { key: "p_leila_rosa", by: "leila_h", hoursAgo: 15, community: "vesperlocal", replyTo: "p_rosa", tone: "supportive", text: "Rosa, darling, we thanked you. With our faces. Come by, first one's on me." },
  { key: "p_marisol", by: "pastry_marisol", hoursAgo: 14, community: "nineto", text: "Lamination is 15 hours of patience and one second of ruin. Today: survived. 🥐" },
  { key: "p_lucca", by: "arch_lucca", hoursAgo: 13, community: "townhall", text: "The new tower has no relationship with the street. It's a very expensive rejection. Public hearing on the old fish market is on the 3rd.", topics: ["fishmarket", "waterfront"] },
  { key: "p_cheryl", by: "realtor_cheryl", hoursAgo: 12, community: "townhall", replyTo: "p_lucca", tone: "playful", text: "Change is exciting, folks!! Waterfront living is the FUTURE 🏡✨", topics: ["fishmarket", "waterfront"] },
  { key: "p_bea2", by: "bea_okoye", hoursAgo: 11, community: "townhall", replyTo: "p_cheryl", tone: "disagree", text: "Listen, 'exciting' is what people say when they aren't the ones being priced out.", topics: ["fishmarket", "waterfront"] },
  { key: "p_mina", by: "minacho", hoursAgo: 10, community: "lagspike", text: "ok that was NOT my fault. i was lagging. lol sorry chat love u" },
  { key: "p_tomas", by: "analyst_tomas", hoursAgo: 9, community: "lagspike", text: "Our striker: 11 shots, 0 goals. Regression to the mean is coming. 71% sure." },
  { key: "p_tunde", by: "tunde_coach", hoursAgo: 8, community: "lagspike", replyTo: "p_tomas", tone: "playful", text: "Tell that to the striker, Tomás. He's sixteen. Go team ⚽" },
  { key: "p_noor", by: "noor_s", hoursAgo: 8, community: "heartbeats", text: "I give excellent advice and follow almost none of it. Please don't tell my supervisor." },
  { key: "p_hana", by: "social_hana", hoursAgo: 7, community: "heartbeats", replyTo: "p_noor", tone: "supportive", text: "be gentle with yourself. i'm trying to take my own advice. results: mixed." },
  { key: "p_conf1", by: "camilareyes", hoursAgo: 6, community: "confessional", text: "I told my best friend I forgave her. I haven't. I'm not sure I can." },
  { key: "p_conf2", by: "teo_no_signal", hoursAgo: 5.5, community: "confessional", text: "I've typed 'I miss you' to someone about six times. Never sent it. Not sure why I'm telling strangers." },
  { key: "p_zuri", by: "ink_zuri", hoursAgo: 6, community: "studiofloor", text: "someone wanted their ex's name covered with a bat. best brief of the year. books open" },
  { key: "p_amir", by: "amir_frames", hoursAgo: 5, community: "studiofloor", text: "Saturday: two weddings, one rain delay, one groom who forgot the rings. golden hour saved us all. 📷" },
  { key: "p_rowan", by: "rowan_zines", hoursAgo: 4, community: "studiofloor", text: "zine #14: 'things i said to the espresso machine'. 12 copies. all feelings. photocopy this" },
  { key: "p_cormac", by: "cormac_deckhand", hoursAgo: 3, community: "vesperlocal", text: "swell: 4ft @ 11s. wind offshore. i am a god. also late for work. sound" },
  { key: "p_pernille", by: "pernille_books", hoursAgo: 3, community: "coldboot", text: "A 'guaranteed 40% return' is not an investment. It is a confession." },
  { key: "p_vik2", by: "vik_d", hoursAgo: 2, community: "coldboot", replyTo: "p_pernille", tone: "neutral", text: "Interesting. I'd add that the guarantee is usually the only thing that is guaranteed." },
  { key: "p_marcus2", by: "mhale_ledger", hoursAgo: 2, community: "thewire", text: "Still waiting on Lumen Labs' return figures. 'Healthy single digits' is not a number.", topics: ["lumen", "pulse", "returns"] },
  { key: "p_dax2", by: "daxattack", hoursAgo: 1, community: "thewire", replyTo: "p_marcus2", tone: "playful", text: "We're at healthy single digits on returns, honestly better than industry avg. Marcus, always happy to chat 🙂" },
  { key: "p_teo2", by: "teo_no_signal", hoursAgo: 1, community: "bassline", text: "new song is 60% chords, 40% regret. working title: 'tacos at 2am (reprise)'" },
  { key: "p_grace", by: "ophelia_s", hoursAgo: 0.5, community: "bassline", text: "finished a chorus today... it sounded like a door closing quietly. is that a good thing?" },
];

/** The beliefs the founding cast already hold about the four seeded claims. */
export const SEED_BELIEFS: { who: string; claim: keyof typeof CLAIM_DEFS; stance: "believes" | "doubts" | "disbelieves" | "unsure"; conf: number; learned?: boolean }[] = [
  { who: "daxattack", claim: "LUMEN", stance: "believes", conf: 1 },
  { who: "daxattack", claim: "FLEE", stance: "disbelieves", conf: 1, learned: true },
  { who: "priya_r", claim: "LUMEN", stance: "believes", conf: 1, learned: true },
  { who: "priya_r", claim: "FLEE", stance: "doubts", conf: 0.7 },
  { who: "mhale_ledger", claim: "LUMEN", stance: "unsure", conf: 0.55 },
  { who: "mhale_ledger", claim: "FLEE", stance: "doubts", conf: 0.7 },
  { who: "wren_wonders", claim: "LUMEN", stance: "believes", conf: 0.7 },
  { who: "wren_wonders", claim: "FLEE", stance: "believes", conf: 0.8 },
  { who: "roz_codes", claim: "LUMEN", stance: "believes", conf: 0.6 },
  { who: "roz_codes", claim: "FLEE", stance: "doubts", conf: 0.6 },
  { who: "vik_d", claim: "LUMEN", stance: "believes", conf: 0.5 },
  { who: "samw_19", claim: "LUMEN", stance: "unsure", conf: 0.5 },
  { who: "samw_19", claim: "FLEE", stance: "disbelieves", conf: 0.7 },
  { who: "junopark", claim: "FEST", stance: "believes", conf: 0.5 },
  { who: "teo_no_signal", claim: "FEST", stance: "disbelieves", conf: 0.8 },
  { who: "leila_h", claim: "FEST", stance: "disbelieves", conf: 1, learned: true },
  { who: "welder_gus", claim: "FARE", stance: "believes", conf: 0.6 },
  { who: "gmbeki", claim: "FARE", stance: "disbelieves", conf: 0.9, learned: true },
  { who: "bea_okoye", claim: "FARE", stance: "unsure", conf: 0.5 },
  { who: "bahar_busdriver", claim: "FARE", stance: "believes", conf: 0.5 },
  { who: "sparky_donal", claim: "FARE", stance: "believes", conf: 0.6 },
];
