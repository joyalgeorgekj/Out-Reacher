# Out-Reacher setup (Node 22)

## Computer
1. `.env`: `GEMINI_API_KEY=...`
2. `node --env-file=.env src/app.mjs`, open http://localhost:4321
3. Chrome: `chrome://extensions` > Developer mode > Load unpacked > `extension/`

## Phone (same Wi-Fi, computer on)
1. Add to `.env`: `HOST=0.0.0.0` and `DASH_KEY=a-long-random-phrase`; restart.
2. On the phone open `http://COMPUTER_IP:4321/?key=YOUR_KEY`
3. On the computer, set the same key in the extension's settings.
Plain http: use only on a Wi-Fi you trust, never forward this port to the internet.

## Firefox for Android extension (optional)
1. Get free API keys at addons.mozilla.org (Developer Hub > Manage API Keys).
2. Run `node build-firefox.mjs`, then `cd dist-firefox && npx web-ext@8 sign --channel=unlisted --api-key=... --api-secret=...`
3. Copy the signed `.xpi` to the phone.
4. Firefox > Settings > About Firefox > tap the logo 5 times, go back > Install extension from file.
5. In the extension settings enter `http://COMPUTER_IP:4321` and your key.

## GitHub daily digest
Remove the old flow, then commit and push:
    git rm --ignore-unmatch src/scan.mjs src/followup.mjs src/handle-comment.mjs .github/workflows/issue-ops.yml
Enable Issues and Actions, then run "Daily lead digest" once from the Actions tab.
The first issue lists the top 30; the rest of that first batch counts as seen.

## Sending
Dry run is on by default (extension settings). Queue: 2 minutes between sends
(`SEND_GAP_SECONDS`), limits 5 LinkedIn and 10 email a day.
