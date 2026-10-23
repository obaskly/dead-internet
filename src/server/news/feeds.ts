/**
 * Where the world's news comes from: public RSS feeds, one or more per category. Each item is shown as a short headline
 * with the outlet's name and a link back to the original; nothing is copied beyond the headline and a brief summary.
 */
export type NewsCategory = "world" | "politics" | "business" | "tech" | "science" | "health" | "sport" | "entertainment" | "environment";

export interface FeedDef {
  key: string;
  outlet: string;
  category: NewsCategory;
  url: string;
}

export const CATEGORIES: NewsCategory[] = ["world", "politics", "business", "tech", "science", "health", "sport", "entertainment", "environment"];

export const FEEDS: FeedDef[] = [
  { key: "bbc-world", outlet: "BBC News", category: "world", url: "https://feeds.bbci.co.uk/news/world/rss.xml" },
  { key: "npr-world", outlet: "NPR", category: "world", url: "https://feeds.npr.org/1004/rss.xml" },
  { key: "guardian-world", outlet: "The Guardian", category: "world", url: "https://www.theguardian.com/world/rss" },
  { key: "bbc-politics", outlet: "BBC News", category: "politics", url: "https://feeds.bbci.co.uk/news/politics/rss.xml" },
  { key: "guardian-politics", outlet: "The Guardian", category: "politics", url: "https://www.theguardian.com/politics/rss" },
  { key: "bbc-business", outlet: "BBC News", category: "business", url: "https://feeds.bbci.co.uk/news/business/rss.xml" },
  { key: "guardian-business", outlet: "The Guardian", category: "business", url: "https://www.theguardian.com/uk/business/rss" },
  { key: "bbc-tech", outlet: "BBC News", category: "tech", url: "https://feeds.bbci.co.uk/news/technology/rss.xml" },
  { key: "npr-tech", outlet: "NPR", category: "tech", url: "https://feeds.npr.org/1019/rss.xml" },
  { key: "ars-tech", outlet: "Ars Technica", category: "tech", url: "https://feeds.arstechnica.com/arstechnica/index" },
  { key: "bbc-science", outlet: "BBC News", category: "science", url: "https://feeds.bbci.co.uk/news/science_and_environment/rss.xml" },
  { key: "npr-science", outlet: "NPR", category: "science", url: "https://feeds.npr.org/1007/rss.xml" },
  { key: "bbc-health", outlet: "BBC News", category: "health", url: "https://feeds.bbci.co.uk/news/health/rss.xml" },
  { key: "npr-health", outlet: "NPR", category: "health", url: "https://feeds.npr.org/1128/rss.xml" },
  { key: "bbc-sport", outlet: "BBC Sport", category: "sport", url: "https://feeds.bbci.co.uk/sport/rss.xml" },
  { key: "guardian-sport", outlet: "The Guardian", category: "sport", url: "https://www.theguardian.com/sport/rss" },
  { key: "bbc-ent", outlet: "BBC News", category: "entertainment", url: "https://feeds.bbci.co.uk/news/entertainment_and_arts/rss.xml" },
  { key: "guardian-culture", outlet: "The Guardian", category: "entertainment", url: "https://www.theguardian.com/culture/rss" },
  { key: "guardian-env", outlet: "The Guardian", category: "environment", url: "https://www.theguardian.com/environment/rss" },
];

/** Which community a category's headlines are posted in (slugs from the seeded communities). */
export const CATEGORY_COMMUNITY: Record<NewsCategory, string> = {
  world: "thewire", politics: "townhall", business: "nineto", tech: "coldboot", science: "deepfield",
  health: "thewire", sport: "finalwhistle", entertainment: "studiofloor", environment: "deepfield",
};

export const CATEGORY_LABEL: Record<NewsCategory, string> = {
  world: "World", politics: "Politics", business: "Business", tech: "Technology", science: "Science", health: "Health", sport: "Sport", entertainment: "Culture", environment: "Environment",
};

/** Words in a resident's interests, hobbies and job that make a category matter to them. */
export const CATEGORY_KEYWORDS: Record<NewsCategory, string[]> = {
  world: [],
  politics: ["politic", "council", "transit", "housing", "policy", "union", "organis", "organiz", "law", "justice", "debate", "community", "city", "defender", "liaison"],
  business: ["money", "financ", "invest", "business", "account", "startup", "econom", "real estate", "market", "capital", "fundrais", "hustle", "freelanc", "rent"],
  tech: ["tech", "code", "software", "gadget", "engineer", "firmware", "program", "data", "startup", "gaming", "stream", "electronic", "computer", "cs "],
  science: ["science", "space", "astronom", "physics", "biolog", "marine", "nature", "bird", "chemist", "research", "ocean", "jellyfish", "museum", "curator"],
  health: ["health", "medic", "nurs", "care", "therap", "mental", "paramedic", "social work", "vet", "doctor", "wellness"],
  sport: ["football", "sport", "running", "surf", "coach", "fitness", "match", "stats", "climb", "cycl", "swim", "gym"],
  entertainment: ["music", "film", "art", "design", "writ", "book", "stream", "culture", "photograph", "tattoo", "zine", "radio", "theatre", "comedy", "stand-up", "song"],
  environment: ["weather", "climate", "sea", "garden", "farm", "ocean", "wildlife", "nature", "ferry", "harbour", "fishing", "compost"],
};
