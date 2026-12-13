import fs from 'node:fs/promises';
import path from 'node:path';
import { loadLeads, saveLeads } from './lib/store.mjs';
import { createDraft } from './draft.mjs';
import { commentOnIssue, closeIssue, setIssueLabels, idLabel } from './lib/github.mjs';

const VALID_PLATFORMS = new Set(['email', 'linkedin', 'instagram', 'x']);
const VALID_STATUSES = new Set(['pending_1on1', 'ongoing', 'finished', 'skipped']);

async function run() {
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!eventPath) throw new Error('Missing GITHUB_EVENT_PATH.');

  const event = JSON.parse(await fs.readFile(eventPath, 'utf8'));
  const issueNumber = event.issue?.number;
  const issueLabels = (event.issue?.labels || []).map((l) => l.name);
  const commentBody = (event.comment?.body || '').trim();
  const sender = event.comment?.user?.login;

  if (!commentBody.startsWith('/') || sender === 'github-actions[bot]') {
    console.log('Ignoring non-command or bot comment.');
    return;
  }

  const leads = await loadLeads();
  const lead = leads.find(
    (l) => l.githubIssueNumber === issueNumber || issueLabels.includes(idLabel(l.id))
  );

  if (!lead) {
    console.log(`No lead matched issue #${issueNumber}.`);
    return;
  }

  lead.githubIssueNumber = issueNumber;
  const parts = commentBody.split(/\s+/);
  const cmd = parts[0].toLowerCase();

  // Command 1: Add founder contact & generate platform-specific draft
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
    await setIssueLabels(issueNumber, lead);
    await commentOnIssue(
      issueNumber,
      [
        `Draft ready for **${platform}** (\`${target}\`):`,
        '',
        '```text',
        lead.messages.initialDraft,
        '```',
        '**Next options:**',
        '- `/sent` — mark as sent and start the 7-day follow-up clock',
        '- `/contact <platform> <target> [Name]` — regenerate or switch platform',
        '- `/status skipped` — drop this lead and close issue'
      ].join('\n')
    );
    return;
  }

  // Command 2: Log initial message or Day 7 follow-up as sent
  if (cmd === '/sent') {
    if (lead.status === 'followup_due') {
      lead.dates.followupSentAt = new Date().toISOString();
      await saveLeads(leads);
      await commentOnIssue(
        issueNumber,
        [
          'Follow-up logged as sent. Auto-closes in 14 days if there is no reply.',
          '',
          '**If they reply:** `/status pending_1on1` | `/status ongoing` | `/status finished`'
        ].join('\n')
      );
      return;
    }

    lead.status = 'initiated';
    lead.dates.initiatedAt = new Date().toISOString();
    await saveLeads(leads);
    await setIssueLabels(issueNumber, lead);
    await commentOnIssue(
      issueNumber,
      [
        'Marked as `initiated`. I will ping you here in 7 days with a follow-up draft if there is no update.',
        '',
        '**If they reply:** `/status pending_1on1` | `/status ongoing` | `/status finished`'
      ].join('\n')
    );
    return;
  }

  // Command 3: Update lead status (and close if finished/skipped)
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
      await setIssueLabels(issueNumber, lead);
      await commentOnIssue(issueNumber, `Lead marked as \`${nextStatus}\`. Closing issue.`);
      await closeIssue(issueNumber);
      return;
    }

    await saveLeads(leads);
    await setIssueLabels(issueNumber, lead);
    await commentOnIssue(
      issueNumber,
      `Lead updated to \`${nextStatus}\`.\n\n**Next options:** \`/status ongoing\` | \`/status finished\``
    );
  }
}

run().catch((err) => {
  console.error(err.message);
  process.exit(1);
});