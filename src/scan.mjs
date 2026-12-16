import fs from "node:fs/promises";
import path from "node:path";
import { loadLeads, saveLeads, mergeNewLeads } from "./lib/store.mjs";
import {
    fetchYC,
    fetchLaunchHN,
    fetchFundingRSS,
    fetchSecFormD,
    fetchUkCompaniesHouse,
    fetchIndiaMCA,
} from "./lib/sources.mjs";
import { generateJSON } from "./lib/ai.mjs";
import { openLeadIssue } from "./lib/github.mjs";

const FIT_THRESHOLD = 70;
const BATCH_SIZE = 15;
const MAX_SCORE_PER_RUN = 60;

const SCORE_SCHEMA = {
    type: "ARRAY",
    items: {
        type: "OBJECT",
        properties: {
            id: { type: "STRING" },
            fitScore: { type: "INTEGER" },
            fitReason: { type: "STRING" },
        },
        required: ["id", "fitScore", "fitReason"],
    },
};

async function scoreUnscoredLeads(leads) {
    const unscored = leads
    .filter((l) => l.status === 'curated' && l.fitScore === null)
    .slice(0, MAX_SCORE_PER_RUN);

    if (unscored.length === 0) {
        console.log("No unscored leads to evaluate.");
        return { promoted: 0, skipped: 0 };
    }

    const profile = JSON.parse(
        await fs.readFile(path.resolve("data/profile.json"), "utf8"),
    );
    let promoted = 0;
    let skipped = 0;

      for (let i = 0; i < unscored.length; i += BATCH_SIZE) {
    const batch = unscored.slice(i, i + BATCH_SIZE);
    const payload = batch.map(({ id, company, source, summary, website }) => ({
      id,
      company,
      source,
      summary,
      website
    }));

    let results;
    try {
      results = await generateJSON({
        systemInstruction:
          'You are a technical recruiter evaluating early-stage startups for a freelance/full-time JavaScript & TypeScript developer. Score each startup 0-100 based on how likely they need a JS/TS/React/Next.js/Node.js developer right now. Keep fitReason to one concise sentence.',
        prompt: `Developer Profile:\n${JSON.stringify(profile, null, 2)}\n\nStartups to score:\n${JSON.stringify(payload, null, 2)}`,
        schema: SCORE_SCHEMA
      });
    } catch (err) {
      console.error(`Batch ${i / BATCH_SIZE + 1} failed, stopping scoring for this run:`, err.message);
      break;
    }

    const resultMap = new Map(results.map((r) => [r.id, r]));

    for (const lead of batch) {
      const scored = resultMap.get(lead.id);
      if (!scored) continue;

      lead.fitScore = scored.fitScore;
      lead.fitReason = scored.fitReason;

      if (scored.fitScore >= FIT_THRESHOLD) {
        lead.status = 'needs_contact';
        promoted++;
      } else {
        lead.status = 'skipped';
        skipped++;
      }
    }

    await new Promise((r) => setTimeout(r, 1500));
  }


    return { promoted, skipped };
}

async function createIssuesForLeads(leads) {
    if (!process.env.GITHUB_TOKEN || !process.env.GITHUB_REPOSITORY) {
        console.log(
            "GITHUB_TOKEN or GITHUB_REPOSITORY not set — skipping issue creation.",
        );
        return 0;
    }

    const ready = leads.filter(
        (l) => l.status === "needs_contact" && !l.githubIssueNumber,
    );
    let created = 0;

    for (const lead of ready) {
        try {
            lead.githubIssueNumber = await openLeadIssue(lead);
            created++;
            console.log(
                `Opened issue #${lead.githubIssueNumber} for ${lead.company}`,
            );
        } catch (err) {
            console.error(
                `Failed to open issue for ${lead.company}:`,
                err.message,
            );
        }
    }

    return created;
}

async function runScan() {
    const sources = [
        { name: "YC", fn: () => fetchYC(100) },
        { name: "ShowHN", fn: () => fetchLaunchHN(100) },
        { name: "FundingRSS", fn: () => fetchFundingRSS() },
        { name: "SEC-FormD", fn: () => fetchSecFormD(7, 100) },
        { name: "UK-CH", fn: () => fetchUkCompaniesHouse(7, 100) },
        { name: "India-MCA", fn: () => fetchIndiaMCA(100) },
    ];

    const results = await Promise.allSettled(sources.map((s) => s.fn()));
    const incoming = [];

    results.forEach((res, i) => {
        if (res.status === "fulfilled") {
            console.log(
                `[${sources[i].name}] fetched ${res.value.length} raw entries`,
            );
            incoming.push(...res.value);
        } else {
            console.error(`[${sources[i].name}] failed:`, res.reason.message);
        }
    });

    const existing = await loadLeads();
    const { merged, addedCount } = mergeNewLeads(existing, incoming);
    console.log(`Merged ${addedCount} new leads (Total: ${merged.length}).`);

    if (process.env.GEMINI_API_KEY) {
        const { promoted, skipped } = await scoreUnscoredLeads(merged);
        console.log(
            `AI Scoring complete: ${promoted} ready for contact, ${skipped} skipped.`,
        );
    } else {
        console.log("GEMINI_API_KEY not set — skipping AI scoring.");
    }

    const issuesCreated = await createIssuesForLeads(merged);
    console.log(`Issues created: ${issuesCreated}`);

    await saveLeads(merged);
}

runScan();
