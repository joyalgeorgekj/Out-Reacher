import { loadLeads, saveLeads } from "./lib/store.mjs";
import { generateJSON } from "./lib/ai.mjs";
import { commentOnIssue, closeIssue } from "./lib/github.mjs";

const DAY_MS = 24 * 60 * 60 * 1000;
const FOLLOWUP_DAYS = 7;
const AUTO_CLOSE_DAYS = 14;

const FOLLOWUP_SCHEMA = {
    type: "OBJECT",
    properties: { message: { type: "STRING" } },
    required: ["message"],
};

function daysSince(isoDate) {
    if (!isoDate) return 0;
    return (Date.now() - new Date(isoDate).getTime()) / DAY_MS;
}

async function draftFollowup(lead) {
    const platform = lead.contact.platform || "email";
    const isCasual = platform === "instagram" || platform === "x";

    const result = await generateJSON({
        systemInstruction: `Write a short, zero-pressure 1-week follow-up from a software developer.
- Max 2 short sentences. No exclamation marks. No guilt-tripping.
- Make it easy to say no (e.g., "if you're not hiring devs yet, no worries").
- Tone: ${isCasual ? "casual, lowercase DM" : "plain, dry email/LinkedIn message"}.`,
        prompt: `Founder: ${lead.contact.founderName || "there"}
Company: ${lead.company}
Platform: ${platform}
Previous message sent 7 days ago:
${lead.messages.initialDraft}`,
        schema: FOLLOWUP_SCHEMA,
    });

    return result.message;
}

async function run() {
    const args = process.argv.slice(2);
    const leads = await loadLeads();

    // Manual: mark follow-up as sent -> node src/followup.mjs --sent <id>
    if (args[0] === "--sent") {
        const lead = leads.find((l) => l.id === args[1]);
        if (!lead) throw new Error(`Lead not found: ${args[1]}`);
        lead.dates.followupSentAt = new Date().toISOString();
        lead.status = "followup_due";
        if (
            process.env.GITHUB_TOKEN &&
            lead.githubIssueNumber &&
            lead.messages.followupDraft
        ) {
            await commentOnIssue(
                lead.githubIssueNumber,
                `7 days passed with no update. Suggested follow-up:\n\n\`\`\`text\n${lead.messages.followupDraft}\n\`\`\`\nReply \`/sent\` once sent, or \`/status finished\` to close.`,
            );
        }
        await saveLeads(leads);
        console.log(`Logged follow-up sent for ${lead.company}.`);
        return;
    }

    // Manual: update status on reply -> node src/followup.mjs --status <id> <pending_1on1|ongoing|finished>
    if (args[0] === "--status") {
        const [, id, nextStatus] = args;
        const allowed = new Set(["pending_1on1", "ongoing", "finished"]);
        if (!allowed.has(nextStatus)) {
            throw new Error(`Invalid status. Use: ${[...allowed].join(", ")}`);
        }
        const lead = leads.find((l) => l.id === id);
        if (!lead) throw new Error(`Lead not found: ${id}`);

        lead.status = nextStatus;
        if (nextStatus === "finished")
            lead.dates.closedAt = new Date().toISOString();
        await saveLeads(leads);
        console.log(`Updated ${lead.company} -> ${nextStatus}.`);
        return;
    }

    // Automated daily check
    let drafted = 0;
    let closed = 0;

    for (const lead of leads) {
        // Day 7: initiated with no follow-up draft yet
        if (
            lead.status === "initiated" &&
            !lead.messages.followupDraft &&
            daysSince(lead.dates.initiatedAt) >= FOLLOWUP_DAYS
        ) {
            if (process.env.GEMINI_API_KEY) {
                lead.messages.followupDraft = await draftFollowup(lead);
            }
            lead.status = "followup_due";
            drafted++;
        }

        // Day 21 (14 days after follow-up sent, or 21 days after initial send with no reply)
        if (lead.status === "followup_due") {
            const refDate = lead.dates.followupSentAt || lead.dates.initiatedAt;
            const limit = lead.dates.followupSentAt
                ? AUTO_CLOSE_DAYS
                : FOLLOWUP_DAYS + AUTO_CLOSE_DAYS;

            if (daysSince(refDate) >= limit) {
                lead.status = "finished";
                if (process.env.GITHUB_TOKEN && lead.githubIssueNumber) {
                    await commentOnIssue(
                        lead.githubIssueNumber,
                        "No reply after 21 days. Marked `finished` and closing.",
                    );
                    await closeIssue(lead.githubIssueNumber);
                }
                lead.dates.closedAt = new Date().toISOString();
                closed++;
            }
        }
    }

    await saveLeads(leads);
    console.log(
        `Follow-up check complete: ${drafted} follow-ups drafted, ${closed} auto-closed.`,
    );
}

run().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
