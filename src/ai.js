/**
 * The one model call per domain: short + long description, a category chosen
 * only from the site's list, tags, and a quality/spam score. Through
 * @profullstack/ai-providers (house rule: c0mpute first, OpenAI/Anthropic as
 * alternating fallbacks). The c0mpute timeout is kept short (15 s) so a waiting
 * user gets the fallback instead of a spinner.
 */
import { createAiProviders } from '@profullstack/ai-providers';

/** c0mpute budget when a paid fallback is configured: short, so the fallback helps. */
export const C0MPUTE_TIMEOUT_MS = 15_000;
/** c0mpute budget with no paid fallback: a 4B CPU node takes 20 to 140 s, and there is nothing to fall back to. */
export const C0MPUTE_SOLO_TIMEOUT_MS = 180_000;

/** Models a keyless caller may run on c0mpute (4B and under are free; the GPU default is paid only). */
export const FREE_C0MPUTE_MODELS = ['huihui_ai/qwen3.5-abliterated:4b', 'qwen3:4b', 'gemma3:4b'];

/**
 * The default router: c0mpute first, then the paid fallbacks (house rule).
 *
 * c0mpute gets 15 s when OPENAI_API_KEY or ANTHROPIC_API_KEY is set (the
 * fallback is there to help), and 180 s when there is no paid fallback, because
 * then a short budget only turns slow answers into failures.
 * BULK_SUBMIT_C0MPUTE_TIMEOUT_MS overrides both.
 *
 * Without C0MPUTE_API_KEY (and no C0MPUTE_MODELS) it asks for the free 4B
 * models, because the paid GPU default would park c0mpute on the first call.
 */
export function createDefaultAi(opts = {}) {
  const env = opts.env ?? process.env;
  const keyless = !(env.C0MPUTE_API_KEY || env.INFERNET_API_KEY) && !(env.C0MPUTE_MODELS || env.C0MPUTE_MODEL);
  const paidOff = /^(0|false|no|off)$/i.test(env.AI_PAID_FALLBACK ?? '') || opts.paidFallback === false;
  const hasPaid = !paidOff && Boolean(env.OPENAI_API_KEY || env.ANTHROPIC_API_KEY || opts.openai?.apiKey || opts.anthropic?.apiKey);
  const timeoutMs = Number(env.BULK_SUBMIT_C0MPUTE_TIMEOUT_MS) || (hasPaid ? C0MPUTE_TIMEOUT_MS : C0MPUTE_SOLO_TIMEOUT_MS);
  return createAiProviders({
    ...opts,
    env,
    c0mpute: { timeoutMs, stallMs: Math.min(timeoutMs, 90_000), ...(keyless ? { models: FREE_C0MPUTE_MODELS } : {}), ...(opts.c0mpute ?? {}) },
  });
}

export const JSON_SCHEMA = {
  type: 'object',
  properties: {
    short: { type: 'string', description: 'One factual sentence, at most 150 characters.' },
    long: { type: 'string', description: '2 to 4 factual sentences, at most 700 characters.' },
    category: { type: 'string', description: 'Exactly one of the allowed categories.' },
    tags: { type: 'array', items: { type: 'string' }, description: '3 to 8 lowercase tags.' },
    quality: { type: 'number', description: '0 to 100: how useful and substantial the site is.' },
    spam: { type: 'boolean', description: 'true for spam, scams, doorway pages, thin affiliate or AI-filler sites.' },
    reason: { type: 'string', description: 'One short sentence explaining the quality score.' },
  },
  required: ['short', 'long', 'category', 'tags', 'quality', 'spam'],
};

const DASHES = /\s*[—―]\s*/g;
const HYPE = /\b(revolutionary|game-?changing|cutting-edge|best-in-class|world-class|seamless(ly)?|unleash|supercharge|next-gen(eration)?|ultimate)\b/gi;

/** Plain text: no em dashes, no markdown, single spaces. */
export function cleanText(s, max) {
  let t = String(s ?? '')
    .replace(DASHES, ', ')
    .replace(/–/g, '-')
    .replace(/[*_`#>]+/g, '')
    .replace(/\s+/g, ' ')
    .replace(/\s+([,.;:!?])/g, '$1')
    .replace(/,\s*,/g, ',')
    .trim();
  if (max && t.length > max) {
    t = t.slice(0, max + 1);
    const cut = Math.max(t.lastIndexOf('. '), t.lastIndexOf(' '));
    t = `${t.slice(0, cut > max * 0.6 ? cut : max).replace(/[,;:\s]+$/, '')}`;
    if (!/[.!?]$/.test(t)) t += '.';
  }
  return t;
}

const slug = (s) => String(s ?? '').toLowerCase().replace(/&/g, 'and').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

/**
 * Validate and normalise a model's JSON. Throws (so the router repairs once and
 * then tries the next provider) when the category is not one of `categories`
 * or a required field is missing.
 * @param {unknown} v
 * @param {string[]} categories
 */
export function normalizeAi(v, categories) {
  if (!v || typeof v !== 'object') throw new Error('expected a JSON object');
  const o = /** @type {Record<string, any>} */ (v);
  const short = cleanText(o.short ?? o.shortDescription ?? o.summary, 160);
  const long = cleanText(o.long ?? o.longDescription ?? o.description, 900);
  if (!short) throw new Error('"short" is required');
  if (!long) throw new Error('"long" is required');
  const want = slug(o.category);
  const category = categories.find((c) => slug(c) === want) ?? categories.find((c) => want && (slug(c).includes(want) || want.includes(slug(c))));
  if (!category) throw new Error(`"category" must be exactly one of: ${categories.join(', ')} (got ${JSON.stringify(o.category ?? null)})`);
  const rawTags = Array.isArray(o.tags) ? o.tags : typeof o.tags === 'string' ? o.tags.split(',') : [];
  const tags = [...new Set(rawTags.map((t) => String(t).toLowerCase().replace(/^#/, '').replace(/[^a-z0-9+.# -]/g, '').trim().replace(/\s+/g, '-')).filter((t) => t && t.length <= 32))].slice(0, 8);
  let quality = Number(o.quality ?? o.score ?? o.qualityScore);
  if (!Number.isFinite(quality)) throw new Error('"quality" must be a number from 0 to 100');
  if (quality > 0 && quality <= 1) quality *= 100;
  if (quality > 100 && quality <= 1000) quality /= 10;
  quality = Math.max(0, Math.min(100, Math.round(quality)));
  const spam = o.spam === true || o.spam === 'true' || o.isSpam === true;
  return { short, long, category, tags, quality, spam, reason: o.reason ? cleanText(o.reason, 200) : null, hype: (short + long).match(HYPE)?.length ?? 0 };
}

/** The prompt, built only from what we fetched. */
export function buildPrompt(meta, categories, { site } = {}) {
  const facts = {
    url: meta.url,
    title: meta.title,
    siteName: meta.siteName,
    description: meta.description,
    manifest: meta.manifest ? { name: meta.manifest.name, description: meta.manifest.description, categories: meta.manifest.categories, isPwa: meta.manifest.isPwa } : null,
    jsonLd: (meta.jsonLd ?? []).slice(0, 3),
    keywords: (meta.keywords ?? []).slice(0, 10),
    tech: meta.tech,
    hasFeed: (meta.feeds ?? []).length > 0,
    language: meta.lang,
    pageText: String(meta.text ?? '').slice(0, 3500),
  };
  const system = [
    `You write directory listings${site ? ` for ${site}` : ''}. Describe what the site is and does, from the facts given only.`,
    'Rules: factual and specific, no hype or marketing adjectives, no em dashes, no emoji, no markdown, do not invent features, pricing or numbers.',
    'Write "short" as one sentence of at most 150 characters and "long" as 2 to 4 sentences of at most 700 characters, in English.',
    `"category" must be copied exactly from this list: ${JSON.stringify(categories)}.`,
    '"quality" is 0 to 100: a real product, project or publication with substance scores high; thin, broken, placeholder, scraped or ad-stuffed pages score low.',
    '"spam" is true for scams, doorway or parked pages, thin affiliate sites, malware, and mass-produced AI filler.',
    'Answer with a JSON object only.',
  ].join('\n');
  return { system, user: JSON.stringify(facts, null, 1) };
}

/**
 * @param {{ generateObject: Function }} ai   an ai-providers router (or anything with generateObject)
 * @param {object} meta
 * @param {string[]} categories
 */
export async function describeSite(ai, meta, categories, opts = {}) {
  const { system, user } = buildPrompt(meta, categories, opts);
  const r = await ai.generateObject({
    name: 'Listing',
    schema: (v) => normalizeAi(v, categories),
    jsonSchema: JSON_SCHEMA,
    system,
    user,
    maxTokens: 900,
    temperature: 0.2,
    feature: 'bulk-submit',
  });
  return { ...r.object, provider: r.provider, model: r.model };
}
