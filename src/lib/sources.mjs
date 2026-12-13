const FUNDING_REGEX =
    /\b(raises|raised|funding|seed|pre-seed|series a|bags|nets|secures)\b/i;

function stripHtml(str = "") {
    return str
        .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
        .replace(/<[^>]+>/g, " ")
        .replace(/\s+/g, " ")
        .trim();
}

function parseRssItems(xml) {
    const items = [];
    const matches = xml.matchAll(/<item>([\s\S]*?)<\/item>/gi);

    for (const [, block] of matches) {
        const title = stripHtml(
            block.match(/<title>([\s\S]*?)<\/title>/i)?.[1],
        );
        const link = stripHtml(block.match(/<link>([\s\S]*?)<\/link>/i)?.[1]);
        const desc = stripHtml(
            block.match(/<description>([\s\S]*?)<\/description>/i)?.[1],
        );
        if (title && link) items.push({ title, link, desc });
    }
    return items;
}

// 1. Y Combinator startups currently hiring (filtered to recent batches)
export async function fetchYC(limit = 20) {
    const res = await fetch(
        "https://yc-oss.github.io/api/companies/hiring.json",
    );
    if (!res.ok) throw new Error(`YC API error: ${res.status}`);
    const data = await res.json();

    return data.slice(0, limit).map((c) => ({
        company: c.name,
        website: c.website || c.url || null,
        source: "yc-hiring",
        summary: `${c.batch ? `[${c.batch}] ` : ""}${c.one_liner || ""}`.trim(),
    }));
}

// 2. Hacker News Show HN (early-stage builders & indie startups)
const OSS_DOMAINS = /(github\.com|gitlab\.com|npmjs\.com|pypi\.org|crates\.io|huggingface\.co|youtube\.com|substack\.com|medium\.com)/i;
const OSS_KEYWORDS = /\b(open[- ]?source|oss|self[- ]?hosted|cli|library|package|framework|plugin|extension|toy|weekend|hobby|my first|free forever)\b/i;
const STARTUP_SIGNALS = /\b(yc|funded|seed|saas|b2b|platform|startup|customers|teams|enterprise|api|analytics|billing|crm|workflow)\b/i;

export async function fetchShowHN(limit = 50) {
  const url = `https://hn.algolia.com/api/v1/search_by_date?tags=show_hn&hitsPerPage=${limit}`;
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HN API error: ${res.status}`);
  const { hits = [] } = await res.json();

  return hits
    .filter((h) => {
      if (!h.title || !h.url) return false;
      if (OSS_DOMAINS.test(h.url)) return false;
      if (OSS_KEYWORDS.test(h.title)) return false;
      return STARTUP_SIGNALS.test(h.title);
    })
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
        { name: "inc42-rss", url: "https://inc42.com/feed/" },
        { name: "techcrunch-rss", url: "https://techcrunch.com/feed/" },
    ];

    const leads = [];

    for (const feed of feeds) {
        const res = await fetch(feed.url, {
            headers: { "User-Agent": "outreach-pipeline/1.0" },
        });
        if (!res.ok) continue;

        const xml = await res.text();
        const items = parseRssItems(xml);

        for (const item of items) {
            if (!FUNDING_REGEX.test(item.title)) continue;
            leads.push({
                company: item.title
                    .split(/\s+(raises|raised|bags|nets|secures)\b/i)[0]
                    .trim(),
                website: item.link,
                source: feed.name,
                summary: `${item.title} — ${item.desc.slice(0, 220)}`,
            });
        }
    }

    return leads;
}

function daysAgoISO(days) {
    const d = new Date(Date.now() - days * 24 * 60 * 60 * 1000);
    return d.toISOString().slice(0, 10);
}

// 4. US SEC EDGAR — Form D (newly funded startups, no API key needed)
export async function fetchSecFormD(lookbackDays = 7, limit = 20) {
    const startdt = daysAgoISO(lookbackDays);
    const enddt = daysAgoISO(0);
    const url = `https://efts.sec.gov/LATEST/search-index?forms=D&dateRange=custom&startdt=${startdt}&enddt=${enddt}&size=${limit}`;

    const res = await fetch(url, {
        headers: {
            "User-Agent":
                process.env.SEC_USER_AGENT ||
                "OutReacher contact@joyalgeorgekj.com",
            Accept: "application/json",
        },
    });
    if (!res.ok) throw new Error(`SEC EDGAR error: ${res.status}`);

    const data = await res.json();
    const hits = data?.hits?.hits || [];

    return hits
        .map((h) => {
            const s = h._source || {};
            const name = Array.isArray(s.display_names)
                ? s.display_names[0]
                : s.entity;
            if (!name) return null;
            const cleanName = name.replace(/\s*\(CIK.*?\)$/i, "").trim();
            const cik = Array.isArray(s.ciks) ? s.ciks[0] : "";
            return {
                company: cleanName,
                website: cik
                    ? `https://www.sec.gov/edgar/browse/?CIK=${cik}`
                    : null,
                source: "us-sec-form-d",
                summary: `Filed SEC Form D on ${s.file_date || startdt} (${s.inc_states?.join(", ") || "US"}).`,
            };
        })
        .filter(Boolean);
}

// 5. UK Companies House — Newly incorporated software/IT firms
export async function fetchUkCompaniesHouse(lookbackDays = 7, limit = 20) {
    const apiKey = process.env.UK_CH_API_KEY;
    if (!apiKey) {
        console.log("[UK-CH] UK_CH_API_KEY not set — skipping.");
        return [];
    }

    const fromDate = daysAgoISO(lookbackDays);
    // 62012 = Software dev, 62020 = IT consultancy, 63120 = Web portals
    const params = new URLSearchParams({
        sic_codes: "62012,62020,63120",
        company_status: "active",
        incorporated_from: fromDate,
        size: String(limit),
    });

    const auth = Buffer.from(`${apiKey}:`).toString("base64");
    const res = await fetch(
        `https://api.company-information.service.gov.uk/advanced-search/companies?${params}`,
        { headers: { Authorization: `Basic ${auth}` } },
    );
    if (!res.ok) throw new Error(`UK Companies House error: ${res.status}`);

    const data = await res.json();
    return (data.items || []).map((c) => ({
        company: c.company_name,
        website: `https://find-and-update.company-information.service.gov.uk/company/${c.company_number}`,
        source: "uk-companies-house",
        summary: `Incorporated ${c.date_of_creation} in ${c.registered_office_address?.locality || "UK"} (SIC: ${(c.sic_codes || []).join(", ")}).`,
    }));
}

// 6. India MCA — Official Company Master Data via data.gov.in OGD API
export async function fetchIndiaMCA(limit = 25) {
    const apiKey = process.env.DATA_GOV_IN_API_KEY;
    if (!apiKey) {
        console.log("[India-MCA] DATA_GOV_IN_API_KEY not set — skipping.");
        return [];
    }

    const params = new URLSearchParams({
        "api-key": apiKey,
        format: "json",
        limit: String(limit),
        "filters[CompanyStatus]": "Active",
    });

    // Optional: set INDIA_MCA_STATE="kerala" or "karnataka" in env to narrow by state
    if (process.env.INDIA_MCA_STATE) {
        params.set("filters[CompanyStateCode]", process.env.INDIA_MCA_STATE);
    }

    const res = await fetch(
        `https://api.data.gov.in/resource/4dbe5667-7b6b-41d7-82af-211562424d9a?${params}`,
    );
    if (!res.ok) throw new Error(`India MCA error: ${res.status}`);

    const data = await res.json();
    return (data.records || [])
        .filter((r) => r.CompanyName)
        .map((r) => ({
            company: r.CompanyName,
            website: null,
            source: "india-mca",
            summary: `MCA Registered (${r.CompanyRegistrationdate_date || "N/A"}) in ${r.CompanyStateCode || "India"} — ${r.nic_code || r.CompanyIndustrialClassification || "Tech/General"} (CIN: ${r.CIN || "N/A"}).`,
        }));
}
