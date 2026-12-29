# Testing (run from the repo root, Node 22)

1. Automated, fake data, safe any time: `node --test tester/app.test.mjs`
2. Real APIs and keys: `node --env-file=.env tester/live.mjs`
   (UK and India show EMPTY without their keys.)
3. Browser checks, by hand. Keep **Dry run** on:
   - [ ] Email lead: Gmail compose opens filled; status "Dry run done".
   - [ ] LinkedIn, connected: message box filled.
   - [ ] LinkedIn, not connected: note filled (also when Connect is under More).
   - [ ] A send that fails: "Ready to paste", text is on the clipboard.
   - [ ] Lead with no contact: Google tab opens, then a name is suggested. Check it is right.
   - [ ] Send now, reorder and countdown in the queue.
   - [ ] Phone: dashboard opens with the key; copy button works.
   - [ ] GitHub: run "Daily lead digest" from the Actions tab; an issue tags you.
4. Then turn dry run off and send one email to your own address first.
