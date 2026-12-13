import fs from 'node:fs/promises';
import path from 'node:path';
import { loadLeads, saveLeads } from './lib/store.mjs';
import { createDraft } from './draft.mjs';
import { commentOnIssue, closeIssue } from './lib/github.mjs';

const VALID_PLATFORMS = new Set(['email', 'linkedin', 'instagram', 'x']);
const VALID_STATUSES = new Set(['pending_1on1', 'ongoing', 'finished', 'skipped']);

async function run() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) throw new Error('Missing GITHUB_EVENT_PATH.');

  const event = JSON.parse(await fs.readFile(eventPath, 'utf8'));
  const issueNumber = event.issue?.number;
  const commentBody = (event.comment?.body || '').trim();
  const sender = event.comment?.user?.login;

  // Ignore bot replies or comments that aren't slash commands
  if (!commentBody.startsWith('/') || sender === 'github-actions[bot]') {
    console.log('Ignoring non-command or bot comment.');
    return;
  }

  const leads = await loadLeads();
  const lead = leads.find((l) => l.githubIssueNumber === issueNumber);
  if (!lead) {
    console.log(`No lead mapped to issue #${issueNumber}.`);
    return;
  }

  const parts = commentBody.split(/\s+/);
  const cmd = parts[0].toLowerCase();

  if (cmd === '/contact') {
    const platform = (parts[1] || '').toLowerCase();
    const target = parts[2];
    const founderName = parts.slice(3).join(' ') || null;

    if (!VALID_PLATFORMS.has(platform) || !target) {
      await commentOnIssue(
        issueNumber,
        'Invalid format. Use: `/contact <email|linkedin|instagram|x> <target> [Founder Name]`'
      );
      return;
    }

    const profile = JSON.parse(await fs.readFile(path.resolve('data/profile.json'), 'utf8'));
    lead.contact = { founderName, platform, target };
    lead.messages.initialDraft = await createDraft(lead, profile);
    lead.status = 'draft_ready';

    await saveLeads(leads);
    await commentOnIssue(
      issueNumber,
      [
        `Draft ready for **${platform}** (\`${target}\`):`,
        '',
        '```text',
        lead.messages.initialDraft,
        '```',
        '**Next step:**',
        '- Copy, send, then reply `/sent` to start the 7-day follow-up timer',
        '- Or run `/contact ...` again to regenerate',
        '- Or reply `/status skipped` to drop this lead'
      ].join('\n')
    );
    return;
  }

  if (cmd === '/sent') {
    if (lead.status === 'followup_due') {
      lead.dates.followupSentAt = new Date().toISOString();
      await saveLeads(leads);
      await commentOnIssue(
        issueNumber,
        'Follow-up logged as sent. Will auto-close in 14 days if there is no reply.\n\n**If they reply:** `/status pending_1on1` or `/status ongoing`'
      );
      return;
    }

    lead.status = 'initiated';
    lead.dates.initiatedAt = new Date().toISOString();
    await saveLeads(leads);
    await commentOnIssue(
      issueNumber,
      'Marked as `initiated`. I will ping you here in 7 days with a follow-up draft if you do not update the status.\n\n**If they reply:** `/status pending_1on1` | `/status ongoing` | `/status finished`'
    );
    return;
  }

  if (cmd === '/status') {
    const nextStatus = (parts[1] || '').toLowerCase();
    if (!VALID_STATUSES.has(nextStatus)) {
      await commentOnIssue(
        issueNumber,
        `Invalid status. Use: \`${[...VALID_STATUSES].join('` | `')}\``
      );
      return;
    }

    lead.status = nextStatus;
    if (nextStatus === 'finished' || nextStatus === 'skipped') {
      lead.dates.closedAt = new Date().toISOString();
      await saveLeads(leads);
      await commentOnIssue(issueNumber, `Lead marked as \`${nextStatus}\`. Closing issue.`);
      await closeIssue(issueNumber);
      return;
    }

    await saveLeads(leads);
    await commentOnIssue(
      issueNumber,
      `Lead updated to \`${nextStatus}\`.\n\n**Later:** \`/status ongoing\` or \`/status finished\``
    );
  }
}

run().catch((err) => {
  console.error(err.message);
  process.exit(1);
});