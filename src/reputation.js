/**
 * Domain reputation, keyless by default: nichedb.dev's public lookup (the
 * ThreatCrush community bans, abuse.ch, SURBL and live DNS blocklists). With
 * THREATCRUSH_API_KEY set, threatcrush.com's API answers instead (same shape,
 * deeper history).
 *
 * Verdict: the DOMAIN itself on a list (abuse.ch indicators, SURBL, Spamhaus
 * DBL / URIBL) is `malicious`. Only an IP it serves from being listed is a
 * `flag`, because shared hosting and CDNs put good sites on listed addresses.
 */

/**
 * @param {object} [opts]
 * @param {string} [opts.apiKey]   THREATCRUSH_API_KEY
 * @param {string} [opts.baseUrl]  default https://threatcrush.com with a key, https://nichedb.dev without
 * @param {number} [opts.malicious] score at or above which a listing is malicious even if only IP-level (default 80)
 */
export function createReputation(opts = {}) {
  const apiKey = opts.apiKey ?? process.env.THREATCRUSH_API_KEY ?? '';
  const baseUrl = (opts.baseUrl ?? (apiKey ? 'https://threatcrush.com' : 'https://nichedb.dev')).replace(/\/$/, '');
  const fetchImpl = opts.fetchImpl ?? globalThis.fetch;
  const threshold = opts.malicious ?? 80;
  return {
    name: apiKey ? 'threatcrush' : 'nichedb',
    /** { verdict: 'clean'|'flag'|'malicious'|'unknown', score, reasons } */
    async check(host) {
      let res;
      try {
        res = await fetchImpl(`${baseUrl}/api/v1/reputation/${encodeURIComponent(host)}`, {
          headers: { accept: 'application/json', ...(apiKey ? { authorization: `Bearer ${apiKey}` } : {}) },
          signal: AbortSignal.timeout(20_000),
        });
      } catch (err) {
        return { verdict: 'unknown', score: null, reasons: [`reputation lookup failed: ${err?.message ?? err}`], source: this.name };
      }
      if (!res.ok) return { verdict: 'unknown', score: null, reasons: [`reputation lookup answered ${res.status}`], source: this.name };
      const j = await res.json().catch(() => null);
      return { ...judgeReputation(j, { threshold }), source: this.name };
    },
  };
}

/** Pure: a nichedb/ThreatCrush reputation answer to a verdict. */
export function judgeReputation(j, { threshold = 80 } = {}) {
  if (!j || typeof j !== 'object') return { verdict: 'unknown', score: null, reasons: ['unreadable reputation answer'] };
  const domainHits = [];
  if (Array.isArray(j.indicators) && j.indicators.length) domainHits.push(...j.indicators.map((i) => `abuse.ch: ${i.threat ?? i.type ?? 'listed'}${i.malware ? ` (${i.malware})` : ''}`));
  if (j.surbl && (j.surbl.status === 'listed' || j.surbl.data?.status === 'listed')) domainHits.push('SURBL listed');
  for (const d of j.dnsbl ?? []) if (d.status === 'listed') domainHits.push(`${d.list}: ${(d.reasons ?? []).join(', ') || 'listed'}`);
  if (j.traffic?.listed) domainHits.push('banned by ThreatCrush servers');
  const ipHits = [];
  for (const a of j.addresses ?? []) {
    if (!a?.listed) continue;
    const lists = (a.dnsbl ?? []).filter((d) => d.status === 'listed').map((d) => d.list);
    ipHits.push(`${a.ip} listed${lists.length ? ` on ${lists.join(', ')}` : ''}`);
  }
  const score = typeof j.score === 'number' ? j.score : null;
  if (domainHits.length || (score != null && score >= threshold)) return { verdict: 'malicious', score, reasons: domainHits.length ? domainHits : (j.reasons ?? []).slice(0, 5) };
  if (ipHits.length) return { verdict: 'flag', score, reasons: ipHits.slice(0, 5) };
  return { verdict: 'clean', score, reasons: [] };
}
