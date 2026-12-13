# Out-Reacher

Automated, zero-cost startup outreach pipeline built with native Node.js ESM and GitHub Actions. It discovers newly registered and funded startups, scores them against your developer profile with Gemini, opens GitHub Issues for top matches, and lets you generate platform-tailored outreach drafts and track follow-ups directly via Issue comments.

---

## How the Workflow Works

The pipeline runs on two GitHub Actions workflows with zero push-loops:

1. **Daily Discovery & Follow-Up (`daily-pipeline.yml` — 8:30 AM IST / `0 3 * * *` UTC)**
   * Fetches newly registered and funded startups from all configured sources.
   * Deduplicates against `data/leads.json`.
   * Scores new leads (`0–100`) against `data/profile.json` using Gemini.
   * Drops low-fit leads (`< 70` → `skipped`) and promotes strong matches (`>= 70` → `needs_contact`).
   * Opens a GitHub Issue for each promoted lead, labels it with `lead.id` and `needs_contact`, and pings `@joyalgeorgekj`.
   * Checks `initiated` leads: drafts a Day 7 follow-up if no update is logged, and auto-closes leads after 21 days of silence.

2. **Issue Command Handler (`issue-ops.yml` — on `/` comments)**
   * Listens for your slash commands on any lead issue.
   * Generates platform-specific copy (Email, LinkedIn, Instagram, or X) once you supply the founder's contact.
   * Updates `data/leads.json`, syncs the issue's status label, and replies with the output and next steps.

### Lead State Machine

```text
curated ──► skipped (< 70 score)
   │
   ▼ (>= 70 score — Issue opened)
needs_contact ──► /contact ──► draft_ready ──► /sent ──► initiated
                                                             │
                                              (Day 7 cron) ◄─┘
                                                   │
                                                   ▼
                                             followup_due ──► (Day 21 cron) ──► finished (Issue closed)
                                                   │
                                       (If founder replies)
                                                   ▼
                                        pending_1on1 / ongoing

```

---

## Data Sources

| Source | Adapter | Auth Required |
| --- | --- | --- |
| **Y Combinator** (Hiring startups) | `yc-hiring` | None |
| **Hacker News** (`Show HN` launches) | `hn-show` | None |
| **Inc42 & TechCrunch** (Funding RSS) | `inc42-rss`, `techcrunch-rss` | None |
| **US SEC EDGAR** (Form D funding filings) | `us-sec-form-d` | `SEC_USER_AGENT` header only |
| **UK Companies House** (New software/IT firms) | `uk-companies-house` | Free `UK_CH_API_KEY` (optional) |
| **India MCA** (Company Master Data via `data.gov.in`) | `india-mca` | Free `DATA_GOV_IN_API_KEY` (optional) |

Adapters without an optional API key are skipped cleanly without failing the workflow.

---

## Project Structure

```text
.
├── .github/workflows/
│   ├── daily-pipeline.yml     # Cron: scan, score, open issues, check follow-ups
│   └── issue-ops.yml          # Event: handles /contact, /sent, /status comments
├── data/
│   ├── profile.json           # Your stack, portfolio, proof-of-work, and criteria
│   └── leads.json             # Single source of truth for all leads
└── src/
    ├── lib/
    │   ├── ai.mjs             # Gemini structured JSON wrapper
    │   ├── github.mjs         # GitHub Issues & Labels REST API helper
    │   ├── sources.mjs        # Startup & government registry adapters
    │   └── store.mjs          # Read/write/deduplicate data/leads.json
    ├── scan.mjs               # Runs adapters, AI scoring, and issue creation
    ├── draft.mjs              # Platform-specific message generator (CLI + module)
    ├── followup.mjs           # Day 7 follow-up drafter & Day 21 auto-closer
    └── handle-comment.mjs     # Parses and executes GitHub Issue slash commands

```

---

## Creating Credentials & Setup

### 1. Gemini API Key (Required)

1. Go to [Google AI Studio](https://aistudio.google.com/) and sign in.
2. Click **Get API key** → **Create API key**.
3. Copy the key for `GEMINI_API_KEY`.

### 2. UK Companies House API Key (Optional)

1. Register at [Companies House Developer Hub](https://developer.company-information.service.gov.uk/).
2. Create an application (select **Live** environment).
3. Under your app, click **Create new key** → choose **REST**.
4. Copy the key for `UK_CH_API_KEY`.

### 3. India MCA / `data.gov.in` API Key (Optional)

1. Create an account at [data.gov.in](https://data.gov.in/).
2. Open your **My Account** / Profile dashboard and generate/copy your **API Key**.
3. Save it as `DATA_GOV_IN_API_KEY`.

### 4. SEC EDGAR User-Agent (No Signup)

SEC requires a `User-Agent` header with an app name and contact email. This is already set in `daily-pipeline.yml` as:

```text
OutReacher contact@yourdomain.com

```

Update the email in `.github/workflows/daily-pipeline.yml` if needed.

### 5. GitHub Repository Configuration

Keep the repository **Private** so your leads, contacts, and drafts remain private.

1. **Add Repository Secrets:**
Go to **Settings → Secrets and variables → Actions → New repository secret** and add:
* `GEMINI_API_KEY` *(required)*
* `UK_CH_API_KEY` *(optional)*
* `DATA_GOV_IN_API_KEY` *(optional)*


2. **Enable Workflow Write Permissions:**
Go to **Settings → Actions → General → Workflow permissions**, select **Read and write permissions**, and click **Save**.
3. **Customize Your Profile:**
Edit `data/profile.json` with your stack, links, featured projects, and target criteria.
4. **Update Owner Handle (if needed):**
In `.github/workflows/issue-ops.yml`, confirm `github.event.comment.user.login == 'joyalgeorgekj'` matches your GitHub username.

---

## How to Use It

### Daily Workflow (via GitHub Issues — Desktop or Mobile)

When the daily pipeline finds strong matches, you will get GitHub notifications for each new `[Lead XX] CompanyName` issue.

1. **Find the founder** on LinkedIn, X, Instagram, or their company website.
2. **Generate a platform-tailored draft** by commenting on the issue:
```text
/contact email founder@startup.io Alex
/contact instagram @alexbuilds Alex
/contact linkedin [https://linkedin.com/in/alex](https://linkedin.com/in/alex) Alex
/contact x @alexbuilds Alex

```


The bot replies with a tailored message in a code block.
3. **Send the message** on that platform, then comment:
```text
/sent

```


This marks the lead `initiated` and starts the 7-day follow-up timer.
4. **Handle follow-ups or replies:**
* If 7 days pass with no update, the bot pings you on the issue with a follow-up draft. Send it and reply `/sent`.
* If the founder replies, update the lead status:
```text
/status pending_1on1
/status ongoing
/status finished
/status skipped

```


* Marking a lead `finished` or `skipped` automatically closes the issue.



### Triggering a Manual Run

Go to **Actions → Daily Outreach Pipeline → Run workflow** to run a scan immediately without waiting for the cron schedule.

---

## Local CLI Usage

Requires **Node.js 22+**.

```bash
# 1. Run scanner + AI scorer locally
GEMINI_API_KEY="your_key" node src/scan.mjs

# 2. Generate a draft for a specific lead ID
GEMINI_API_KEY="your_key" node src/draft.mjs <lead-id> email founder@site.com "Alex"

# 3. Mark a lead as sent (starts 7-day clock)
node src/draft.mjs --sent <lead-id>

# 4. Run Day 7 / Day 21 follow-up checks
GEMINI_API_KEY="your_key" node src/followup.mjs

# 5. Manually log follow-up sent or update status
node src/followup.mjs --sent <lead-id>
node src/followup.mjs --status <lead-id> pending_1on1

```

### Optional Environment Variables

| Variable | Default | Purpose |
| --- | --- | --- |
| `GEMINI_MODEL` | `gemini-3.5-flash-lite` | Override the Gemini model used for scoring and drafting |
| `OWNER_HANDLE` | `joyalgeorgekj` | GitHub username pinged on new issues and replies |
| `INDIA_MCA_STATE` | *(all states)* | Filter India MCA results by state (e.g., `kerala`, `karnataka`) |

---

## Git Tip (Avoiding Divergent Branch Errors)

Because `github-actions[bot]` commits daily updates to `data/leads.json`, configure rebase pulls in your local repo so `git pull` stays clean:

```bash
git config pull.rebase true

```
