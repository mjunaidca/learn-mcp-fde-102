// Splits a policy into passages: one numbered rule each, with the line it is on. One
// rule per passage means a match, its citation and the answer are all about the
// same rule.

export type Passage = { line: number; content: string };

export const MAX_DOCUMENT_CHARACTERS = 20_000;
export const MAX_RULES = 100;
export const MAX_RULE_CHARACTERS = 1_000;

// Something the person who wrote the document can fix, so its message may be shown.
export class PolicyProblem extends Error {}

export function splitPolicy(text: string): Passage[] {
  if (text.length > MAX_DOCUMENT_CHARACTERS) {
    throw new PolicyProblem(`The document is too large: ${text.length} characters, and the limit is ${MAX_DOCUMENT_CHARACTERS}. Split it into several documents.`);
  }
  const passages: Passage[] = [];
  for (const [index, raw] of text.split(/\r?\n/).entries()) {
    const line = index + 1; // people count lines from 1
    const trimmed = raw.trim();
    if (trimmed === "" || trimmed.startsWith("#")) continue; // blank lines and headings

    const rule = /^\d+[.)]\s+(.+)$/.exec(trimmed);
    if (rule) {
      passages.push({ line, content: rule[1]! });
    } else if (/^\s/.test(raw) && passages.length > 0) {
      // An indented line carries on the rule above it.
      passages.at(-1)!.content += ` ${trimmed}`;
    } else {
      // Never skip text quietly: the search would say a rule doesn't exist.
      throw new PolicyProblem(`Line ${line} is not a numbered rule. Start every rule with a number and a dot, for example "1. Refunds take 7 days.", and indent a line that continues the rule above.`);
    }
  }
  if (passages.length === 0) throw new PolicyProblem('The document has no rules. Write each one on its own line, for example "1. Refunds take 7 days."');
  if (passages.length > MAX_RULES) throw new PolicyProblem(`The document is too large: ${passages.length} rules, and the limit is ${MAX_RULES}. Split it into several documents.`);
  const long = passages.find((p) => p.content.length > MAX_RULE_CHARACTERS);
  if (long) throw new PolicyProblem(`The rule on line ${long.line} is too long: ${long.content.length} characters, and the limit is ${MAX_RULE_CHARACTERS}. Split it into several rules.`);
  return passages;
}
