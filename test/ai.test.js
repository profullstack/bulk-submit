import { describe, expect, it } from 'vitest';
import { AiRouter } from '@profullstack/ai-providers';
import { buildPrompt, cleanText, describeSite, normalizeAi } from '../src/ai.js';

const CATS = ['Developer Tools', 'News & Media', 'Games'];

describe('normalizeAi', () => {
  it('normalises a good answer', () => {
    expect(normalizeAi({ short: 'A tool — for builds.', long: 'It builds things – fast.', category: 'developer-tools', tags: ['#Build', 'Type Script', 'build', 'x'.repeat(40)], quality: 0.82, spam: 'false', reason: 'fine' }, CATS)).toEqual({
      short: 'A tool, for builds.',
      long: 'It builds things - fast.',
      category: 'Developer Tools',
      tags: ['build', 'type-script'],
      quality: 82,
      spam: false,
      reason: 'fine',
      hype: 0,
    });
  });
  it('matches categories by slug (News and Media)', () => {
    expect(normalizeAi({ short: 'a', long: 'b', category: 'news and media', tags: [], quality: 50, spam: false }, CATS).category).toBe('News & Media');
  });
  it('throws for a category not in the list, a missing field or a non-numeric score', () => {
    expect(() => normalizeAi({ short: 'a', long: 'b', category: 'Cooking', tags: [], quality: 5, spam: false }, CATS)).toThrow(/must be exactly one of/);
    expect(() => normalizeAi({ long: 'b', category: 'Games', quality: 5 }, CATS)).toThrow(/"short" is required/);
    expect(() => normalizeAi({ short: 'a', long: 'b', category: 'Games', quality: 'high' }, CATS)).toThrow(/quality/);
    expect(() => normalizeAi('nope', CATS)).toThrow(/JSON object/);
  });
  it('clamps quality and reads spam', () => {
    const r = normalizeAi({ short: 'a', long: 'b', category: 'Games', tags: 'one, two', quality: 450, spam: true }, CATS);
    expect(r).toMatchObject({ quality: 45, spam: true, tags: ['one', 'two'] });
  });
});

describe('cleanText', () => {
  it('drops em dashes and markdown, trims to a sentence boundary', () => {
    expect(cleanText('**Bold** claim — really')).toBe('Bold claim, really');
    const long = cleanText('One sentence here. Another sentence that runs on and on and on.', 30);
    expect(long.length).toBeLessThanOrEqual(31);
    expect(long.endsWith('.')).toBe(true);
  });
});

describe('describeSite through the real ai-providers router', () => {
  const provider = (name, texts) => {
    let n = 0;
    return { name, async generate() { return { text: texts[Math.min(n++, texts.length - 1)], model: `${name}-m`, usage: { inputTokens: 1, outputTokens: 1, estimated: true } }; } };
  };
  const meta = { url: 'https://acme.dev/', title: 'Acme', description: 'Builds', text: 'Acme builds TypeScript.' };

  it('pulls JSON out of a fenced answer', async () => {
    const ai = new AiRouter({ primary: [provider('c0mpute', ['Sure!\n```json\n{"short":"Acme builds.","long":"Acme builds TypeScript.","category":"Developer Tools","tags":["ts"],"quality":70,"spam":false}\n```'])] });
    const r = await describeSite(ai, meta, CATS);
    expect(r).toMatchObject({ category: 'Developer Tools', quality: 70, provider: 'c0mpute' });
  });

  it('repairs a bad category once, then falls back to the next provider', async () => {
    const bad = '{"short":"a","long":"b","category":"Cooking","tags":[],"quality":60,"spam":false}';
    const good = '{"short":"Acme builds.","long":"Acme builds TypeScript.","category":"Games","tags":[],"quality":60,"spam":false}';
    const ai = new AiRouter({ primary: [provider('c0mpute', [bad, bad])], fallback: [provider('openai', [good])] });
    const r = await describeSite(ai, meta, CATS);
    expect(r).toMatchObject({ provider: 'openai', category: 'Games' });
  });
});

describe('buildPrompt', () => {
  it('states the rules and the allowed categories', () => {
    const { system, user } = buildPrompt({ url: 'https://a.io', title: 'A', text: 'x'.repeat(9000) }, CATS, { site: 'tsbb.dev' });
    expect(system).toMatch(/no em dashes/);
    expect(system).toContain(JSON.stringify(CATS));
    expect(system).toContain('tsbb.dev');
    expect(JSON.parse(user).pageText.length).toBe(3500);
  });
});
