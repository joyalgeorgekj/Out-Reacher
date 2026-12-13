import fs from "node:fs/promises";
import path from "node:path";
import { loadLeads, saveLeads } from "./lib/store.mjs";
import { generateJSON } from "./lib/ai.mjs";

const VALID_PLATFORMS = new Set(["email", "linkedin", "instagram", "x"]);

const BANNED_PHRASES = [
    "hope this finds you",
    "impressed by",
    "love what you",
    "reaching out",
    "exciting",
    "excited",
    "passionate",
    "synergy",
    "game-changer",
    "innovative",
    "elevate",
    "thrilled",
    "best regards",
    "looking forward to hearing from you",
];

const PLATFORM_RULES = {
    email: `Write a plain, dry cold email from a developer.
- Subject: 2-4 words, lowercase or sentence case (e.g. "JS/TS dev for Acme" or "Frontend/Node help").
- Body: 3 short sentences max. No exclamation marks. No flattery.
- Mention 2-3 relevant tools from the stack (not all of them) and 1 project link.
Example style:
Subject: JS/TS dev — Acme
Hey Alex,
Saw Acme just launched the invoicing tool. I've been building React, Next.js, and Node apps for 3 years—most recently shipped a Next.js + Redis URL shortener (joyalgeorgekj.com). If you need an extra engineer to help ship, happy to chat.`,

    linkedin: `Write a short, dry LinkedIn DM (under 300 characters). No exclamation marks, no flattery. Set subject to "".
Example style:
Hey Alex, saw Acme's launch. I'm a JS/TS dev (React, Next.js, Node) with 3 yrs experience—work is at joyalgeorgekj.com. Let me know if you're bringing on engineering help.`,

    instagram: `Write a casual, lowercase Instagram DM (2 short lines max). No greeting like "Hi there!", no sign-off, no exclamation marks. Set subject to "".
Example style:
hey alex, saw you guys just launched Acme. if you need a JS/TS dev to help build out the web app, my work is at joyalgeorgekj.com — lmk if you're hiring`,

    x: `Write a blunt, builder-to-builder X DM (under 220 characters). No exclamation marks, no buzzwords. Set subject to "".
Example style:
hey alex, saw the Acme launch. if you need a React/Node dev to help ship faster, here's my work: joyalgeorgekj.com. open to a quick chat if you're hiring.`,
};

const DRAFT_SCHEMA = {
    type: "OBJECT",
    properties: {
        subject: { type: "STRING" },
        message: { type: "STRING" },
    },
    required: ["subject", "message"],
};

export async function createDraft(lead, profile) {
    const platform = lead.contact.platform;
    const rules = PLATFORM_RULES[platform];

    const result = await generateJSON({
        systemInstruction: `You are ghostwriting for a pragmatic, no-nonsense software developer. Write like a real human typing quickly—short sentences, zero hype, zero flattery, zero exclamation marks.

NEVER use any of these phrases: ${BANNED_PHRASES.join(", ")}.
NEVER list more than 3 technologies.
Pick ONLY ONE item from proofOfWork that fits best.

Platform: ${platform}
${rules}`,
        prompt: `Developer:
Name: ${profile.name}
Stack: ${profile.stack.join(", ")}
Portfolio: ${profile.portfolioUrl}
Projects: ${JSON.stringify(profile.proofOfWork)}

Target:
Founder: ${lead.contact.founderName || "there"}
Company: ${lead.company}
What they do: ${lead.summary}`,
        schema: DRAFT_SCHEMA,
    });

    return platform === "email" && result.subject
        ? `Subject: ${result.subject}\n\n${result.message}`
        : result.message;
}

async function run() {
    const args = process.argv.slice(2);
    const leads = await loadLeads();

    // Mode 1: Mark a lead as initiated (sent)
    if (args[0] === "--sent") {
        const id = args[1];
        const lead = leads.find((l) => l.id === id);
        if (!lead) throw new Error(`Lead not found: ${id}`);

        lead.status = "initiated";
        lead.dates.initiatedAt = new Date().toISOString();
        await saveLeads(leads);
        console.log(`Marked "${lead.company}" (${id}) as initiated.`);
        return;
    }

    const profile = JSON.parse(
        await fs.readFile(path.resolve("data/profile.json"), "utf8"),
    );

    // Mode 2: CLI input -> node src/draft.mjs <id> <platform> <target> [founderName]
    if (args.length >= 3) {
        const [id, rawPlatform, target, ...nameParts] = args;
        const platform = rawPlatform.toLowerCase();

        if (!VALID_PLATFORMS.has(platform)) {
            throw new Error(
                `Invalid platform "${platform}". Use: ${[...VALID_PLATFORMS].join(", ")}`,
            );
        }

        const lead = leads.find((l) => l.id === id);
        if (!lead) throw new Error(`Lead not found: ${id}`);

        lead.contact = {
            founderName: nameParts.join(" ") || null,
            platform,
            target,
        };

        const draft = await createDraft(lead, profile);
        lead.messages.initialDraft = draft;
        lead.status = "draft_ready";

        await saveLeads(leads);
        console.log(
            `\n--- Draft Ready (${platform}) for ${lead.company} ---\n`,
        );
        console.log(draft);
        console.log("\n--------------------------------------------------");
        return;
    }

    // Mode 3: Batch mode -> draft any lead with contact info but no initialDraft
    const pending = leads.filter(
        (l) =>
            l.contact?.platform &&
            l.contact?.target &&
            !l.messages?.initialDraft,
    );

    if (pending.length === 0) {
        console.log("No leads waiting for drafts.");
        return;
    }

    for (const lead of pending) {
        if (!VALID_PLATFORMS.has(lead.contact.platform)) continue;
        lead.messages.initialDraft = await createDraft(lead, profile);
        lead.status = "draft_ready";
        console.log(
            `Drafted ${lead.contact.platform} message for ${lead.company}`,
        );
    }

    await saveLeads(leads);
}

run().catch((err) => {
    console.error(err.message);
    process.exit(1);
});
