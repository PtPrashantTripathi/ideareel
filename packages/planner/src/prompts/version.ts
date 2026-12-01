// Versions of everything that decides what the model is told. Part of every replay-cache key and of Storyboard.meta.provenance:
// bump it whenever the system rules, the few-shot examples or the layout of a user message change (a test pins the rules text
// and fails with a reminder when the text changed without a bump).
export const PROMPT_VERSION = 'ideareel-planner/4';
