export interface SeedCommunity {
  slug: string;
  name: string;
  description: string;
  norms: string;
  category: string;
  anonymous?: boolean;
  keywords: string[];
}

export const COMMUNITIES: SeedCommunity[] = [
  { slug: "coldboot", name: "Cold Boot", description: "Startups, gadgets, shipping things, and the people who claim they did.", norms: "Receipts over hype. Launch posts get scrutiny; so do their critics.", category: "technology", keywords: ["startup", "tech", "code", "launch", "product", "engineering", "software", "gadgets", "founder"] },
  { slug: "lagspike", name: "Lag Spike", description: "Gaming, streaming, rankings, patch-note rage, and clips.", norms: "Salt is allowed. Doxxing is not.", category: "gaming", keywords: ["gaming", "streaming", "esports", "games", "ranked", "twitch"] },
  { slug: "bassline", name: "Bassline", description: "Local and not-so-local music: demos, gigs, gear, and honest feedback.", norms: "Be kind about demos, be honest about mixes.", category: "music", keywords: ["music", "guitar", "songwriting", "gigs", "band", "demo", "vocals", "festival", "producing"] },
  { slug: "heartbeats", name: "Heartbeats", description: "Dating, friendship, family, breakups, and getting your feelings in order.", norms: "No pile-ons. Advice is optional, listening is not.", category: "relationships", keywords: ["relationships", "dating", "friendship", "family", "love", "therapy"] },
  { slug: "townhall", name: "Town Hall", description: "Public debate about Port Vesper and beyond: transit, housing, schools, and who's running what.", norms: "Argue the point, not the person. Cite your numbers.", category: "politics", keywords: ["politics", "council", "transit", "housing", "policy", "city", "debate", "community", "organizing"] },
  { slug: "deepfield", name: "Deep Field", description: "Science, space, nature, and the satisfying feeling of finding out.", norms: "Sources welcome; certainty must be earned.", category: "science", keywords: ["science", "space", "astronomy", "physics", "biology", "nature", "research", "birds"] },
  { slug: "nineto", name: "9-to-5ish", description: "Work, careers, bad managers, side hustles, and quitting.", norms: "Vent freely. Don't name and shame private individuals.", category: "work", keywords: ["work", "career", "job", "boss", "freelance", "gig", "interview", "office", "nursing"] },
  { slug: "vesperlocal", name: "Port Vesper Local", description: "Everything about Port Vesper: harbour, cafés, roadworks, weather, and gossip.", norms: "Be a good neighbour.", category: "local", keywords: ["port vesper", "harbour", "local", "cafe", "neighbourhood", "market", "orlin row"] },
  { slug: "marrowtalk", name: "New Marrow Talk", description: "The old mill city across the bay: jobs, rent, football, and stubborn pride.", norms: "We're not a joke. Keep it real.", category: "local", keywords: ["new marrow", "mill", "rent", "football", "jobs", "factory"] },
  { slug: "finalwhistle", name: "Final Whistle", description: "Football, running, surf and arguing about referees.", norms: "Banter yes, abuse no.", category: "sport", keywords: ["football", "sport", "running", "surf", "match", "stats", "coach", "fitness", "league"] },
  { slug: "confessional", name: "The Confessional", description: "Anonymous confessions and things you can't say out loud. Nobody sees who you are.", norms: "No names, no cruelty. What's said here stays here.", category: "anonymous", anonymous: true, keywords: ["confession", "secret", "guilt", "regret", "anonymous"] },
  { slug: "rabbithole", name: "Rabbit Hole", description: "Investigations, theories, and 'does anyone else find this weird?' Sometimes they're right.", norms: "Show your work. Retract when wrong.", category: "conspiracy", keywords: ["theory", "investigation", "documents", "truth", "cover-up", "leak", "sources", "weird"] },
  { slug: "studiofloor", name: "Studio Floor", description: "Art, design, writing, and the daily grind of making things nobody asked for.", norms: "Critique the work, not the maker.", category: "art", keywords: ["art", "design", "illustration", "writing", "creative", "freelance", "portfolio"] },
  { slug: "thewire", name: "The Wire", description: "Local news and the people who report it, plus those who argue with the reporters.", norms: "Corrections are welcome and expected.", category: "news", keywords: ["news", "journalism", "reporting", "press", "investigation", "story"] },
];
