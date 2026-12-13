const FUNDING_REGEX = /\b(raises|raised|funding|seed|pre-seed|series a|bags|nets|secures)\b/i;

function stripHtml(str = '') {
  return str
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function parseRssItems(xml) {
  const items = [];
  const matches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);

  for (const [, block] of matches) {
    const title = stripHtml(block.match(/<title>([\s\S]*?)<\/title>/i)?.[1]);
    const link = stripHtml(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1]);
    const desc = stripHtml(block.match(/<description>([\s\S]*?)<\/description>/i)?.[1]);
    if (title && link) items.push({ title, link, desc });
  }
  return items;
}

// 1. Y Combinator startups currently hiring (filtered to recent batches)
export async function fetchYC(limit = 20) {
  const res = await fetch('https://yc-oss.github.io/api/companies/hiring.json');
  if (!res.ok) throw new Error(`YC API error: ${res.status}`);
  const data = await res.json();

  return data.slice(0, limit).map((c) => ({
    company: c.name,
    website: c.website || c.url || null,
    source: 'yc-hiring',
    summary: `${c.batch ? `[${c.batch}] ` : ''}${c.one_liner || ''}`.trim()
  }));
}

// 2. Hacker News Show HN (early-stage builders & indie startups)
export async function fetchShowHN(limit = 20) {
  const url = `https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&hitsPerPage=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HN API error: ${res.status}`);
  const { hits = [] } = await res.json();

  return hits
    .filter((h) => h.title && h.url)
    .map((h) => {
      const cleanTitle = h.title.replace(/^Show HN:\s*/i, '').trim();
      const company = cleanTitle.split(/[-–—:|]/)[0].trim();
      return {
        company,
        website: h.url,
        source: 'hn-show',
        summary: cleanTitle
      };
    });
}

// 3. Startup Funding RSS Feeds (Inc42 + TechCrunch)
export async function fetchFundingRSS() {
  const feeds = [
    { name: 'inc42-rss', url: 'https://inc42.com/feed/' },
    { name: 'techcrunch-rss', url: 'https://techcrunch.com/feed/' }
  ];

  const leads = [];

  for (const feed of feeds) {
    const res = await fetch(feed.url, {
      headers: { 'User-Agent': 'outreach-pipeline/1.0' }
    });
    if (!res.ok) continue;

    const xml = await res.text();
    const items = parseRssItems(xml);

    for (const item of items) {
      if (!FUNDING_REGEX.test(item.title)) continue;
      leads.push({
        company: item.title.split(/\s+(raises|raised|bags|nets|secures)\b/i)[0].trim(),
        website: item.link,
        source: feed.name,
        summary: `${item.title} — ${item.desc.slice(0, 220)}`
      });
    }
  }

  return leads;
}