/**
 * Ambiguous entities that must NOT be auto-merged by fuzzy matcher.
 * These are terms that appear as both a person and a place/battle/thing.
 * When fuzzy-match sees a candidate match against these, it MUST
 * require exact match (not Levenshtein/substring) to merge.
 *
 * Format: canonical -> disambiguation notes
 */
export const AMBIGUOUS_ENTITIES: Record<string, string> = {
  // History — person vs battle/place
  "hastings": "Warren Hastings (Governor-General) vs Battle of Hastings vs Lord Hastings",
  "cornwallis": "Lord Cornwallis (Governor-General) vs Surrender of Cornwallis",
  "victoria": "Queen Victoria vs Lake Victoria vs Victoria (city) vs Victoria (station)",
  "bentinck": "Lord William Bentinck vs other Bentincks",
  "clive": "Robert Clive vs Clive (place)",
  "dalhousie": "Lord Dalhousie (Governor-General) vs Dalhousie (place in Himachal)",
  "canning": "Lord Canning vs canning (process)",
  "ripon": "Lord Ripon vs Ripon (city)",

  // General — common names that appear as both person and thing
  "washington": "George Washington vs Washington (state/city)",
  "lincoln": "Abraham Lincoln vs Lincoln (city) vs Lincoln (car brand)",
  "jackson": "Andrew Jackson vs Michael Jackson vs Jackson (city)",
  "curie": "Marie Curie vs Curie (unit)",
  "tesla": "Nikola Tesla vs Tesla (company) vs Tesla (unit)",
  "ford": "Henry Ford vs Ford (company) vs Ford (river crossing)",
  "edison": "Thomas Edison vs Edison (city) vs Edison (company)",
  "newton": "Isaac Newton vs Newton (unit) vs Newton (city)",
  "einstein": "Albert Einstein vs Einstein (unit)",

  // Indian context (extend as needed)
  "gandhi": "Mahatma Gandhi vs Indira Gandhi vs Rajiv Gandhi vs Gandhi (surname)",
  "nehru": "Jawaharlal Nehru vs Nehru (surname) vs Nehru (institution)",
  "patel": "Sardar Patel vs Patel (surname) vs Patel (common)",
  "tagore": "Rabindranath Tagore vs Tagore (surname)",
  "bose": "Subhas Chandra Bose vs Bose (surname) vs Bose (company)",
};

/**
 * Returns true if the given entity name is ambiguous and should
 * require EXACT match (not fuzzy) to merge with other mentions.
 */
export function isAmbiguous(entityText: string): boolean {
  const lower = entityText.toLowerCase().trim();
  return Object.keys(AMBIGUOUS_ENTITIES).some(
    (key) => lower === key || lower.endsWith(" " + key),
  );
}

/**
 * Returns the disambiguation note for an ambiguous entity, or null.
 */
export function getAmbiguityNote(entityText: string): string | null {
  const lower = entityText.toLowerCase().trim();
  for (const [key, note] of Object.entries(AMBIGUOUS_ENTITIES)) {
    if (lower === key || lower.endsWith(" " + key)) return note;
  }
  return null;
}
