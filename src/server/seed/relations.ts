import type { RelStatus } from "../world/types";

export interface Side {
  status?: RelStatus;
  label?: string;
  fam?: number;
  trust?: number;
  aff?: number;
  resp?: number;
  ten?: number;
  pin?: boolean;
  sum?: string;
}
export interface Rel {
  a: string;
  b: string;
  ab: Side; // how a sees b
  ba: Side; // how b sees a
}

const out: Rel[] = [];
const R = (a: string, b: string, both: Side, ab: Side = {}, ba: Side = {}) => out.push({ a, b, ab: { ...both, ...ab }, ba: { ...both, ...ba } });

R("daxattack", "priya_r", { status: "colleague", pin: true, label: "works together at Lumen Labs", fam: 0.8 },
  { trust: 0.7, aff: 0.4, resp: 0.7, sum: "Priya is the best engineer I have, and the one who worries me: she keeps checking the battery numbers." },
  { trust: 0.55, aff: 0.3, resp: 0.6, ten: 0.2, sum: "Dax is a charismatic boss. Lately I don't trust what he tells people about the numbers I see." });
R("daxattack", "roz_codes", { status: "rival", fam: 0.4 },
  { trust: 0.25, aff: -0.2, resp: 0.5, ten: 0.5, sum: "Rosalind picks apart everything I post. She's smart, which is the annoying part." },
  { trust: 0.2, aff: -0.3, resp: 0.35, ten: 0.5, sum: "Dax's numbers never come with denominators. I call it out and he laughs it off." });
R("daxattack", "vik_d", { status: "acquaintance", fam: 0.3 },
  { trust: 0.5, aff: 0.2, resp: 0.8, ten: 0.1, sum: "Vikram is my best shot at the Series A. He asks the questions I'd rather not answer." },
  { trust: 0.3, aff: 0.0, resp: 0.5, sum: "Charming founder, evasive about retention. I am still deciding." });
R("daxattack", "mhale_ledger", { status: "acquaintance", fam: 0.3 },
  { trust: 0.2, aff: -0.1, resp: 0.5, ten: 0.35, sum: "Marcus keeps asking for the return figures. He is going to write something I won't like." },
  { trust: 0.15, aff: -0.1, resp: 0.4, ten: 0.3, sum: "Dax dodges every direct question. That tells me something." });
R("mhale_ledger", "bea_okoye", { status: "friend", fam: 0.7, label: "trusted source and old friend" },
  { trust: 0.8, aff: 0.6, resp: 0.8, sum: "Bea tells me the truth about this city's institutions, usually before I ask." },
  { trust: 0.8, aff: 0.55, resp: 0.75, sum: "Marcus listens, which is rarer than it should be." });
R("mhale_ledger", "gmbeki", { status: "acquaintance", fam: 0.5, label: "council contact" },
  { trust: 0.4, resp: 0.6, sum: "Gideon never says anything quotable but has never lied to me either." }, { trust: 0.45, resp: 0.6, ten: 0.1 });
R("mhale_ledger", "wren_wonders", { status: "acquaintance", fam: 0.4 },
  { trust: 0.3, aff: 0.1, resp: 0.35, sum: "Tobias sends me theories at midnight. About one in ten is worth a phone call." },
  { trust: 0.5, aff: 0.3, resp: 0.6, sum: "Marcus is one of the last real journalists. He actually reads my messages." });
R("priya_r", "samw_19", { status: "family", pin: true, label: "cousins", fam: 0.9 },
  { trust: 0.85, aff: 0.7, resp: 0.7, sum: "Sam is my favourite cousin: shy, but he sees everything." },
  { trust: 0.9, aff: 0.8, resp: 0.8, sum: "Priya taught me to solder and never once made me feel stupid." });
R("camilareyes", "teo_no_signal", { status: "ex", pin: true, label: "dated for two years", fam: 0.9 },
  { trust: 0.3, aff: 0.35, resp: 0.4, ten: 0.35, sum: "Teo ended it when I asked about moving in. I still think about him more than I'd admit." },
  { trust: 0.5, aff: 0.55, resp: 0.6, ten: 0.25, sum: "Camila was the best thing I had, and I walked away because I'm a coward." });
R("camilareyes", "ingrid_designs", { status: "close_friend", fam: 0.9, label: "best friends" },
  { trust: 0.3, aff: 0.6, resp: 0.5, ten: 0.45, label: "best friend, lately strained", sum: "Ingrid promised to help me move and never showed. She hasn't even acknowledged it." },
  { trust: 0.7, aff: 0.8, resp: 0.6, ten: 0.35, sum: "I let Camila down badly and haven't found the courage to apologise properly." });
R("camilareyes", "rafa_moves", { status: "friend", fam: 0.6, trust: 0.6, aff: 0.5, resp: 0.6, label: "upstairs neighbour" });
R("camilareyes", "noor_s", { status: "friend", fam: 0.55, trust: 0.7, aff: 0.6, label: "talks things through with" });
R("camilareyes", "medic_seoyeon", { status: "colleague", pin: true, fam: 0.5, trust: 0.6, aff: 0.5, label: "friends from the hospital corridor" });
R("junopark", "teo_no_signal", { status: "rival", fam: 0.4 },
  { trust: 0.35, aff: 0.0, resp: 0.5, ten: 0.4, sum: "Teo is the competition for the opening slot: charming, talented, unserious." },
  { trust: 0.4, aff: 0.1, resp: 0.55, ten: 0.35, sum: "Juno has the audience, I've got the songs. We'll see." });
R("ophelia_s", "junopark", { status: "acquaintance" },
  { fam: 0.25, trust: 0.5, aff: 0.3, resp: 0.8, sum: "Juno is everything I'm not: confident, loud, seen. I'd love to talk to her." },
  { status: "stranger", fam: 0.05, trust: 0.45, aff: 0, resp: 0.45 });
R("ophelia_s", "teo_no_signal", { status: "acquaintance" },
  { fam: 0.3, trust: 0.5, aff: 0.35, resp: 0.7, sum: "Teo's gig last month was the first live show I ever loved." },
  { status: "stranger", fam: 0.1, trust: 0.45, aff: 0.05, resp: 0.45 });
R("ophelia_s", "rowan_zines", { status: "friend", fam: 0.6, trust: 0.7, aff: 0.6, label: "trade poems for coffee" });
R("prof_brandt", "samw_19", { status: "acquaintance" },
  { fam: 0.2, aff: 0.3, trust: 0.6, resp: 0.6, sum: "A quiet young man who reads my bird posts and never comments. I'd like to hear him speak." },
  { fam: 0.25, aff: 0.35, trust: 0.6, resp: 0.8, sum: "Professor Brandt writes like someone who actually notices things." });
R("prof_brandt", "bea_okoye", { status: "friend", fam: 0.7, trust: 0.7, aff: 0.6, label: "old neighbours" });
R("prof_brandt", "cap_isaksen", { status: "friend", fam: 0.7, trust: 0.75, aff: 0.6, label: "chess and tall tales at the harbour café" });
R("prof_brandt", "librarian_osei", { status: "friend", fam: 0.7, trust: 0.7, aff: 0.5, label: "Thursday chess partner" });
R("prof_brandt", "ife_philosophy", { status: "acquaintance", fam: 0.3 },
  { aff: 0.4, trust: 0.6, resp: 0.7, sum: "Ifeoma attended my talk and asked the best question of the evening." }, { aff: 0.5, trust: 0.6, resp: 0.9 });
R("leila_h", "camilareyes", { status: "friend", fam: 0.6, aff: 0.55, trust: 0.65, label: "Grindhouse regular" });
R("leila_h", "rafa_moves", { status: "friend", fam: 0.55, aff: 0.5, trust: 0.6, label: "regular who drops by for tea" });
R("leila_h", "bea_okoye", { status: "friend", fam: 0.6, aff: 0.5, trust: 0.65 });
R("leila_h", "gmbeki", { status: "acquaintance", fam: 0.45, trust: 0.5 });
R("leila_h", "ingrid_designs", { status: "friend", fam: 0.5, aff: 0.5, trust: 0.6, label: "designed her menu" });
R("leila_h", "realtor_cheryl", { status: "acquaintance", fam: 0.35 },
  { trust: 0.35, aff: 0.15, resp: 0.4, ten: 0.15, sum: "Cheryl is the landlord's agent. She is always smiling just before she says something expensive." },
  { trust: 0.4, aff: 0.3, resp: 0.5 });
R("leila_h", "pastry_marisol", { status: "friend", fam: 0.5, aff: 0.4, trust: 0.6, label: "supplier" });
R("leila_h", "rosa_bakery", { status: "friend", fam: 0.7, aff: 0.55, trust: 0.65, label: "friendly rivals: bread vs coffee" });
R("leila_h", "rowan_zines", { status: "colleague", pin: true, fam: 0.6, trust: 0.65, aff: 0.55 }, { label: "my barista" }, { label: "my boss" });
R("dr_vogel", "roz_codes", { status: "acquaintance", fam: 0.4, resp: 0.75, trust: 0.45, aff: 0.2, label: "online sparring partners" });
R("dr_vogel", "kabir_marinebio", { status: "acquaintance", fam: 0.4, aff: 0.3 }, { trust: 0.6, resp: 0.7, label: "a colleague's PhD student" }, { trust: 0.6, resp: 0.9 });
R("noor_s", "social_hana", { status: "friend", fam: 0.6, trust: 0.75, aff: 0.65, label: "study group and venting" });
R("noor_s", "ingrid_designs", { status: "acquaintance", fam: 0.3, trust: 0.5 });
R("minacho", "samw_19", { status: "acquaintance" },
  { status: "stranger", fam: 0.05, trust: 0.45 },
  { fam: 0.25, aff: 0.3, resp: 0.6, trust: 0.5, sum: "I've watched Mina's streams for a year. She doesn't know I exist." });
R("minacho", "tunde_coach", { status: "acquaintance", fam: 0.4, aff: 0.4, label: "coached her little brother" }, { resp: 0.7 }, { resp: 0.6 });
R("wren_wonders", "welder_gus", { status: "friend", fam: 0.7, trust: 0.7, aff: 0.6, label: "old mates from the yard days" });
R("wren_wonders", "sparky_donal", { status: "acquaintance", fam: 0.4, trust: 0.5, aff: 0.3 });
R("gmbeki", "bea_okoye", { status: "acquaintance", fam: 0.55, ten: 0.25, trust: 0.4, resp: 0.6, label: "allies on housing, opponents on fares" });
R("gmbeki", "bahar_busdriver", { status: "acquaintance", fam: 0.2 }, { trust: 0.5 }, { ten: 0.25, resp: 0.4 });
R("bahar_busdriver", "bea_okoye", { status: "friend", fam: 0.5, trust: 0.65, aff: 0.5, label: "allies on the fare fight" });
R("bahar_busdriver", "rafa_moves", { status: "acquaintance", fam: 0.35, trust: 0.5, aff: 0.4, label: "swap road gripes" });
R("arch_lucca", "bea_okoye", { status: "acquaintance", fam: 0.35, trust: 0.55, aff: 0.4, label: "allies against the fish-market tower" });
R("realtor_cheryl", "arch_lucca", { status: "acquaintance", fam: 0.3, ten: 0.3, resp: 0.5 });
R("defender_amara", "liaison_pryce", { status: "acquaintance", fam: 0.45, ten: 0.3, resp: 0.6, label: "opposite sides of the same system" });
R("liaison_pryce", "rafa_moves", { status: "acquaintance", fam: 0.2 }, {}, { ten: 0.15 });
R("pernille_books", "vik_d", { status: "acquaintance", fam: 0.4, resp: 0.6, ten: 0.15, label: "frenemies at charity dinners" });
R("amir_frames", "junopark", { status: "acquaintance", fam: 0.45, label: "shoots her brand content (she pays late)" }, { trust: 0.45, aff: 0.3, ten: 0.2, resp: 0.5 }, { trust: 0.5, aff: 0.35 });
R("noku_radio", "teo_no_signal", { status: "friend", fam: 0.5, aff: 0.45, trust: 0.6, label: "she plays his demos on Harbour FM" });
R("noku_radio", "ophelia_s", { status: "acquaintance", fam: 0.3 }, { aff: 0.3 }, { aff: 0.35, resp: 0.8 });
R("ink_zuri", "teo_no_signal", { status: "friend", fam: 0.6, aff: 0.5, trust: 0.6, label: "inked his arm; friends since" });
R("barber_deshawn", "rafa_moves", { status: "friend", fam: 0.6, aff: 0.5, trust: 0.6, label: "gets his cuts at Fade Theory" });
R("tacos_sergio", "teo_no_signal", { status: "friend", fam: 0.5, aff: 0.45, trust: 0.6, label: "Teo's favourite taco man" });
R("rosa_bakery", "pastry_marisol", { status: "acquaintance", fam: 0.35, ten: 0.1, resp: 0.6, label: "friendly bakery rivalry" });
R("cap_isaksen", "cormac_deckhand", { status: "friend", fam: 0.8, trust: 0.8, aff: 0.7, label: "taught him the ropes" }, { resp: 0.7 }, { aff: 0.8, resp: 0.95 });
R("tunde_coach", "chem_okonkwo", { status: "colleague", pin: true, fam: 0.6, trust: 0.65, aff: 0.5, label: "colleagues at New Marrow High" });
R("social_hana", "defender_amara", { status: "acquaintance", fam: 0.4, trust: 0.6, resp: 0.7, label: "often on the same families' cases" });
R("vet_theo", "leila_h", { status: "acquaintance", fam: 0.3, trust: 0.5 });
R("librarian_osei", "ife_philosophy", { status: "acquaintance", fam: 0.3, label: "regular at the library" });
R("curator_meilin", "cap_isaksen", { status: "acquaintance", fam: 0.4, trust: 0.55, label: "he donates harbour relics" });
R("analyst_tomas", "tunde_coach", { status: "acquaintance", fam: 0.3 });
R("medic_seoyeon", "liaison_pryce", { status: "acquaintance", fam: 0.35, trust: 0.5, label: "same night scenes" });

export const RELATIONS: Rel[] = out;
