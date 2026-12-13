import fs from 'node:fs/promises';
import path from 'node:path';

const LEADS_PATH = path.resolve('data/leads.json');

export async function loadLeads() {
  try {
    const raw = await fs.readFile(LEADS_PATH, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err.code === 'ENOENT') return [];
    throw err;
  }
}

export async function saveLeads(leads) {
  await fs.mkdir(path.dirname(LEADS_PATH), { recursive: true });
  await fs.writeFile(LEADS_PATH, JSON.stringify(leads, null, 2) + '\n', 'utf8');
}

export function makeLeadId(company) {
  return company
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/(^-|-$)/g, '');
}

export function mergeNewLeads(existing, incoming) {
  const seen = new Set(existing.map((l) => l.id));
  const added = [];

  for (const item of incoming) {
    const id = makeLeadId(item.company);
    if (!id || seen.has(id)) continue;

    seen.add(id);
    added.push({
      id,
      company: item.company.trim(),
      website: item.website || null,
      source: item.source,
      summary: item.summary || '',
      fitScore: null,
      fitReason: null,
      status: 'curated',
      contact: { founderName: null, platform: null, target: null },
      messages: { initialDraft: null, followupDraft: null },
      dates: {
        discoveredAt: new Date().toISOString(),
        initiatedAt: null,
        followupSentAt: null,
        closedAt: null
      },
      githubIssueNumber: null
    });
  }

  return { merged: [...existing, ...added], addedCount: added.length };
}