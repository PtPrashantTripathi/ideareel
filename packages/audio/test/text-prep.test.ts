import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { prepareSpeech } from '../src/index.ts';

// prepareSpeech: `clean` is the captions text, `spoken` is what the engine reads. The table is the contract for the rules in
// docs/design/02-audio-timeline.md section 3 as reduced by docs/DECISIONS.md (no spoken override field; lexicon + deterministic rules).

describe('prepareSpeech table', () => {
  const cases: { name: string; text: string; spoken: string; lexicon?: Record<string, string> }[] = [
    { name: 'plain text is unchanged', text: 'The bill goes to the House.', spoken: 'The bill goes to the House.' },
    { name: 'digits are left to the engine', text: 'In 2024, 3.5 million people voted.', spoken: 'In 2024, 3.5 million people voted.' },
    { name: 'built-in lexicon beats the acronym rule', text: 'SQL is great.', spoken: 'sequel is great.' },
    { name: 'acronyms are spelled out', text: 'Use the API today.', spoken: 'Use the A P I today.' },
    { name: 'word-like caps stay', text: 'NASA and the FBI.', spoken: 'NASA and the F B I.' },
    { name: 'shouted words stay', text: 'NOW is the time, NEVER wait.', spoken: 'NOW is the time, NEVER wait.' },
    { name: 'plural acronyms', text: 'APIs and CPUs.', spoken: "A P I's and C P U's." },
    { name: 'possessive acronyms', text: "The FBI's file, NASA's launch.", spoken: "The F B I's file, NASA's launch." },
    { name: 'hyphenated acronym', text: 'AI-powered tools', spoken: 'A I-powered tools' },
    { name: 'two-letter acronym', text: 'The US and UK.', spoken: 'The U S and U K.' },
    { name: 'single capital letters are not acronyms', text: 'I said A or B.', spoken: 'I said A or B.' },
    { name: 'ampersand', text: 'Cats & dogs', spoken: 'Cats and dogs' },
    { name: 'ampersand inside initialisms', text: 'R&D at AT&T', spoken: 'R and D at A T and T' },
    { name: 'percent attached to a number', text: 'Up 50% this year, 3 % more.', spoken: 'Up 50 percent this year, 3 percent more.' },
    { name: 'percent keeps trailing punctuation', text: 'It rose 12%.', spoken: 'It rose 12 percent.' },
    { name: 'arrows', text: 'Idea → video, then A->B.', spoken: 'Idea to video, then A to B.' },
    { name: 'standalone plus and equals', text: '1 + 1 = 2', spoken: '1 plus 1 equals 2' },
    { name: 'plus inside a word is untouched', text: 'C++ is old.', spoken: 'C++ is old.' },
    { name: 'lexicon keeps surrounding punctuation', text: '"SQL," he said.', spoken: '"sequel," he said.' },
    { name: 'lexicon in lower case matches any case', text: 'Kubernetes scales.', spoken: 'koo ber net ees scales.' },
    { name: 'lexicon with a hyphenated key', text: 'Wi-Fi works.', spoken: 'why fy works.' },
    { name: 'project lexicon wins over the built-in one', text: 'Nginx rocks.', spoken: 'engine x rocks.', lexicon: { Nginx: 'engine x' } },
    { name: 'project lexicon: capitalised keys are exact', text: 'US and us', spoken: 'you ess and us', lexicon: { US: 'you ess' } },
    { name: 'project lexicon can keep a word that would be spelled', text: 'The HUGO site.', spoken: 'The hugo site.', lexicon: { HUGO: 'hugo' } },
    { name: 'lexicon possessive', text: "SQL's speed", spoken: "sequel's speed" },
    { name: 'embedded say commands are stripped', text: 'Hello [[slnc 500]] world', spoken: 'Hello slnc 500 world' },
    { name: 'whitespace collapses', text: '  two   spaces\there \n ', spoken: 'two spaces here' },
    { name: 'empty text', text: '', spoken: '' },
  ];

  it.each(cases)('$name', ({ text, spoken, lexicon }) => {
    expect(prepareSpeech(text, lexicon).spoken).toBe(spoken);
  });
});

describe('prepareSpeech clean text and words', () => {
  it('strips anchor markers from clean, words and spoken', () => {
    const p = prepareSpeech('The {#a1}bill goes to the {#a2}House {#a3}now');
    expect(p.clean).toBe('The bill goes to the House now');
    expect(p.words).toEqual(['The', 'bill', 'goes', 'to', 'the', 'House', 'now']);
    expect(p.spoken).toBe('The bill goes to the House now');
  });

  it('does not let markers or their position change the result', () => {
    expect(prepareSpeech('A {#a1}SQL query').spoken).toBe(prepareSpeech('A SQL query').spoken);
  });

  it('keeps display words untouched by pronunciation rules (captions show what was written)', () => {
    const p = prepareSpeech('SQL & 50% of APIs');
    expect(p.words).toEqual(['SQL', '&', '50%', 'of', 'APIs']);
    expect(p.clean).toBe('SQL & 50% of APIs');
    expect(p.spoken).toBe("sequel and 50 percent of A P I's");
  });

  it('is deterministic and never produces double spaces or edge whitespace', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 80 }), (text) => {
        const a = prepareSpeech(text);
        expect(prepareSpeech(text)).toEqual(a);
        expect(a.spoken).toBe(a.spoken.trim());
        expect(a.spoken).not.toMatch(/\s{2,}/);
        expect(a.clean).toBe(a.words.join(' '));
      }),
    );
  });
});
