const OWNER_HANDLE = process.env.OWNER_HANDLE || 'joyalgeorgekj';

async function ghFetch(endpoint, method = 'GET', body = null) {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  if (!token || !repo) {
    throw new Error('Missing GITHUB_TOKEN or GITHUB_REPOSITORY.');
  }

  const res = await fetch(`https://api.github.com/repos/${repo}${endpoint}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: 'application/vnd.github+json',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2022-11-28'
    },
    body: body ? JSON.stringify(body) : undefined
  });

  if (!res.ok) {
    throw new Error(`GitHub API ${res.status}: ${await res.text()}`);
  }
  return res.json();
}

export async function openLeadIssue(lead) {
  const body = [
    `@${OWNER_HANDLE} New curated lead ready for contact.`,
    '',
    `**Company:** ${lead.company}`,
    `**Website:** ${lead.website || 'N/A'}`,
    `**Source:** ${lead.source}`,
    `**Fit Score:** ${lead.fitScore}/100 — ${lead.fitReason}`,
    `**Summary:** ${lead.summary}`,
    '',
    '---',
    '**Next step — reply with one of these:**',
    '- `/contact email founder@site.com Founder Name`',
    '- `/contact instagram @handle Founder Name`',
    '- `/contact linkedin https://linkedin.com/in/... Founder Name`',
    '- `/contact x @handle Founder Name`',
    '- `/status skipped`'
  ].join('\n');

  const issue = await ghFetch('/issues', 'POST', {
    title: `[Lead ${lead.fitScore}] ${lead.company}`,
    body
  });
  return issue.number;
}

export async function commentOnIssue(issueNumber, text) {
  return ghFetch(`/issues/${issueNumber}/comments`, 'POST', {
    body: `@${OWNER_HANDLE}\n\n${text}`
  });
}

export async function closeIssue(issueNumber) {
  return ghFetch(`/issues/${issueNumber}`, 'PATCH', { state: 'closed' });
}