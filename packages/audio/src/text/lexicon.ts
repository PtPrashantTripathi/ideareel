// Pronunciation data for text preparation. A project can pass its own Record<string, string> (loaded from pronunciations.yaml by the
// CLI) on top of DEFAULT_LEXICON; this package never reads files for it, so prepareSpeech stays pure and cache keys follow its output.

/**
 * Built-in respellings, applied before the acronym rule so "SQL" is "sequel" rather than "S Q L".
 * Matching: a key written in lower case matches case-insensitively ("kubernetes" also matches "Kubernetes");
 * a key with any capital letter matches exactly ("US" never captures the pronoun "us").
 */
export const DEFAULT_LEXICON: Readonly<Record<string, string>> = {
  SQL: 'sequel',
  JPEG: 'jay peg',
  GUI: 'gooey',
  CAPTCHA: 'cap cha',
  Nginx: 'engine ex',
  kubernetes: 'koo ber net ees',
  'Wi-Fi': 'why fy',
  wifi: 'why fy',
};

/**
 * ALL-CAPS tokens that are read as ordinary words, so the acronym rule must not spell them out
 * (NASA is "nasa", not "N A S A"; a shouted NOW is "now"). Extend through the lexicon for project-specific cases.
 */
export const WORD_LIKE_CAPS: ReadonlySet<string> = new Set([
  'NASA', 'NATO', 'OPEC', 'UNESCO', 'UNICEF', 'LASER', 'RADAR', 'SONAR', 'SCUBA', 'ASAP', 'OK',
  'NO', 'YES', 'WOW', 'NOW', 'NEW', 'BIG', 'ALL', 'ONE', 'TWO', 'TEN', 'ANY', 'HOW', 'WHY', 'WHO', 'NOT',
  'AND', 'THE', 'FOR', 'BUT', 'YOU', 'YOUR', 'THIS', 'THAT', 'WITH', 'FROM', 'NEVER', 'ALWAYS', 'HUGE',
  'FREE', 'STOP', 'WAIT', 'HELP', 'LOVE', 'BOOM', 'BAM', 'ZOOM', 'HEY', 'GO',
]);
