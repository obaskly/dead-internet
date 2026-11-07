/**
 * Small plain phrases about what people are doing in the town's places. Used by the encounter resolver and by the "where you are" line.
 * Everything here is read by residents, so it stays ordinary and human: no word about how the world is made, and nothing about the
 * town's strange parts (the walls, the bricked-up door, the open sea, the shut ferry terminal, the lighthouse). `tests/townlife.test.ts` scans it.
 */

/** What a visitor to a place is doing. Gerund phrases with no pronoun, so they read the same in anybody's memory. */
export const VISIT: Record<string, string[]> = {
  grindhouse: ["waiting on a coffee", "at the window table with a notebook", "queuing for a pastry", "stirring a cup that had gone cold", "reading at the counter"],
  bakery: ["queuing for bread", "choosing between two loaves", "waiting for the warm tray", "counting coins at the till"],
  tacos: ["waiting for an order", "eating standing up by the truck", "squeezing lime over a plate"],
  anchor: ["at the bar with a drink", "in a corner booth", "reading the chalk board", "waiting on a round"],
  market: ["weighing up tomatoes at a stall", "walking the stalls with a bag", "haggling over a bunch of herbs", "looking over the fish"],
  park: ["on a bench", "walking a slow lap", "sitting on the grass", "throwing crumbs to the pigeons"],
  library: ["browsing the shelves", "at a reading table", "returning a stack of books"],
  pier: ["leaning on the rail", "watching the water", "walking out along the boards"],
  beach: ["walking along the waterline", "sitting on a towel", "skimming stones"],
  pitch: ["watching a kickabout from the touchline", "stretching by the goal", "kicking a ball about"],
  fade: ["in the chair", "waiting for a cut", "flicking through a magazine"],
  hotel: ["in the lobby", "at the front desk", "waiting by the lifts"],
  museum: ["reading a placard", "looking at the little brass clock in the glass case", "making a slow loop of the hall"],
  playhouse: ["checking the posters", "waiting for the doors to open", "in the foyer"],
  vets: ["waiting with a carrier on the lap", "in the waiting room", "at reception"],
  bank: ["queuing for the counter", "filling in a slip at the side desk", "waiting to be called through", "checking a paying-in book"],
  chapel: ["sitting quietly in a pew", "lighting a candle", "reading the notice board in the porch"],
  cemetery: ["walking slowly between the rows", "standing a while at a grave", "tidying a plot"],
};

/** What somebody working at that place is doing. */
export const SHIFT: Record<string, string[]> = {
  grindhouse: ["pulling shots at the bar", "wiping down the counter", "changing the milk"],
  bakery: ["boxing up pastries", "stacking the day's loaves", "at the till"],
  tacos: ["working the griddle", "calling out orders"],
  anchor: ["pulling pints", "collecting glasses"],
  library: ["stamping returns", "re-shelving a trolley"],
  fade: ["cutting hair", "sweeping up"],
  hotel: ["at the front desk", "carrying a case across the lobby"],
  museum: ["at the ticket desk", "guiding a visitor round the hall"],
  playhouse: ["setting out the foyer", "taping up a poster"],
  vets: ["at reception", "writing up a chart"],
  bank: ["at the counter", "going through a loan file", "answering the phone at the desk"],
  chapel: ["setting out the chairs", "sweeping the aisle"],
  cemetery: ["trimming the grass", "raking the paths"],
};

/** Small ordinary things a person standing there might notice. Nothing that is not plain daily life; read by residents, so no word about how the world is made or about the town's strange parts. */
export const SIGHTS: Record<string, string[]> = {
  grindhouse: ["the window is steamed up", "somebody has left a newspaper folded on the counter", "the chalkboard still lists yesterday's special", "the milk jug is clinking behind the counter"],
  bakery: ["the window is fogged up with warm bread", "the last tray of rolls is going fast", "there is flour dust all along the counter"],
  tacos: ["the griddle is hissing", "a queue is forming at the hatch", "the air smells of lime and charred onion"],
  anchor: ["the chalk board by the bar has been rubbed out and rewritten", "somebody has put coins in the jukebox", "the lamps are low and the booths are filling"],
  market: ["a stallholder is stacking crates", "the fish is laid out on ice", "somebody is arguing cheerfully over the price of figs"],
  park: ["pigeons are working the path", "a dog has got loose and is being chased", "someone is feeding the ducks with the wrong kind of bread"],
  library: ["somebody has fallen asleep over an atlas", "the returns trolley is full", "the radiator is ticking"],
  pier: ["gulls are lined up along the rail", "the planks creak underfoot", "somebody's fishing line is tangled round a post"],
  beach: ["a line of seaweed runs along the tideline", "a dog is chasing gulls", "the sand is dotted with footprints"],
  pitch: ["somebody is pumping up a ball", "the goalposts need a coat of paint", "a kickabout is being half-organised"],
  fade: ["the clippers are buzzing", "the floor is carpeted in hair", "a magazine lies open at the crossword"],
  hotel: ["a porter is wheeling a trolley of cases", "the lobby smells of floor polish", "a bell rings at the desk"],
  museum: ["footsteps echo in the hall", "a guide is explaining the old brass clock in the glass case to two visitors", "the display cases have just been polished"],
  playhouse: ["posters are being taped up", "somebody is practising a line in the foyer", "the box office is about to shut"],
  vets: ["a puppy is yapping in the waiting room", "somebody's carrier is wobbling on a knee", "the radio plays softly at reception"],
  bank: ["a queue has formed at the one open counter", "somebody is arguing quietly with a form", "the pen on its chain does not work"],
  chapel: ["the bell has just stopped ringing", "somebody has left fresh flowers by the door", "the light through the window falls across the front pews"],
  cemetery: ["the grass has just been cut", "someone has left a jar of flowers by a grave", "a robin is hopping along the path"],
};

const FALLBACK_VISIT = ["passing through"];
const FALLBACK_SHIFT = ["at work"];

export function pick<T>(r: () => number, xs: readonly T[]): T {
  return xs[Math.min(xs.length - 1, Math.floor(r() * xs.length))];
}

export function visiting(place: string, r: () => number): string {
  return pick(r, VISIT[place] ?? FALLBACK_VISIT);
}

export function working(place: string, r: () => number): string {
  return pick(r, SHIFT[place] ?? FALLBACK_SHIFT);
}

/** What the weather is called when people mention it (null when there is nothing worth saying about it). */
export function weatherTalk(label: string): string | null {
  switch (label) {
    case "heavy rain": return "the downpour";
    case "light rain": return "the drizzle";
    case "rain": return "the rain";
    case "thick mist": return "the thick mist";
    case "mist": return "the mist";
    case "overcast": return "the grey sky";
    case "cloudy": return null;
    default: return null;
  }
}

/** What two people who stop for a minute talk about. Small and varied, so one phrase never becomes the town's habit. */
const SMALL_TALK = [
  "how the week was going",
  "how busy the town was",
  "somebody's dog",
  "the price of everything",
  "what they had on later",
  "a thing one of them had seen on the way over",
  "who was supposed to be on the late shift",
  "the state of the pavements",
  "whether it was worth staying out",
  "nothing much",
];

/** One topic for a short chat: the weather when it is worth a word, otherwise something from the everyday bank. */
export function chatTopic(r: () => number, label: string): string {
  const wx = weatherTalk(label);
  if (wx && r() < 0.55) return wx;
  return pick(r, SMALL_TALK);
}
