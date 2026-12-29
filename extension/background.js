// Settings live in the extension's options page. Dry run is on until you turn it off.
const config = () => chrome.storage.local.get({ api: 'http://localhost:4321', key: '1', dry: true, on: true });
const post = async (route, body = {}) => {
  const { api, key } = await config();
  return (await fetch(api + route, { method: 'POST', headers: { 'X-OR': key }, body: JSON.stringify(body) })).json();
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

chrome.runtime.onInstalled.addListener(() => chrome.alarms.create('poll', { periodInMinutes: 0.5 }));
chrome.alarms.onAlarm.addListener(run);
chrome.runtime.onMessage.addListener(() => { run(); });

let busy = false;
async function run() {
  if (busy) return;
  busy = true;
  try {
    const { dry, on } = await config();
    if (!on) return;
    const job = await post('/api/job', { dry: dry }).catch(() => null);
    if (!job?.id) return;
    if (job.mode === 'search') return await search(job);
    let result;
    try {
      const email = job.platform === 'email';
      let url = job.target;
      if (email) {
        const m = job.message.match(/^Subject: (.*)\n\n([\s\S]*)$/);
        url = 'https://mail.google.com/mail/?view=cm&fs=1&' + new URLSearchParams({ to: job.target, su: m?.[1] || '', body: m?.[2] || job.message });
      }
      const tab = await chrome.tabs.create({ url, active: true });
      await sleep(10000);
      const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: email ? sendGmail : sendLinkedIn, args: [job, dry] });
      result = r.result || { status: 'check', error: 'No response from page' };
      // Could not send: open the box, copy the text, and hand over to you
      if (result.status === 'failed') {
        const [h] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: handOver, args: [job] });
        if (h.result) result = { status: 'manual', kind: h.result.kind, error: `${result.error}. ${h.result.hint}` };
        await chrome.tabs.update(tab.id, { active: true });
      }
    } catch (e) {
      result = { status: 'check', error: e.message };
    }
    await post('/api/result', { id: job.id, ...result });
  } finally {
    busy = false;
  }
}

async function search(job) {
  const tab = await chrome.tabs.create({ url: 'https://www.google.com/search?num=10&q=' + encodeURIComponent(job.query), active: false });
  await sleep(6000);
  const [r] = await chrome.scripting.executeScript({ target: { tabId: tab.id }, func: () => ({
    blocked: location.pathname.startsWith('/sorry') || !!document.querySelector('#captcha-form'),
    results: [...document.querySelectorAll('a[href*="linkedin.com/in/"]')].map((a) => ({ url: a.href, title: a.querySelector('h3')?.innerText || '' })).filter((x) => x.title),
  }) });
  // A CAPTCHA tab stays open for you; searches stop for 12 hours
  if (!r.result?.blocked) await chrome.tabs.remove(tab.id);
  await post('/api/search-result', { id: job.id, ...r.result });
}

// Injected into the page: must be self-contained
async function handOver(job) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const deep = (sel, root = document) => [...root.querySelectorAll(sel),
    ...[...root.querySelectorAll('*')].filter((n) => n.shadowRoot).flatMap((n) => deep(sel, n.shadowRoot))];
  const visible = (sel) => deep(sel).find((n) => n.getClientRects().length);
  const email = job.platform === 'email';
  const main = document.querySelector('main section');
  const connected = /(^|\s)1st(\s|$)/.test(main?.innerText || '');
  let box = email ? visible('[role="textbox"]') : visible('textarea[name="message"]');
  const note = !email && (!!box || (!connected && job.mode !== 'accept'));
  if (!box && !note) {
    box = visible('.msg-form__contenteditable');
    if (!box) {
      [...(main?.querySelectorAll('button, a') || [])].find((b) => /^message( |$)/i.test((b.getAttribute('aria-label') || b.innerText || '').trim()))?.click();
      await wait(4000);
      box = visible('.msg-form__contenteditable');
    }
  }
  const text = note ? job.note : job.message;
  let copied = false;
  if (text) {
    document.addEventListener('copy', (e) => { e.clipboardData.setData('text/plain', text); e.preventDefault(); copied = true; }, { once: true, capture: true });
    document.execCommand('copy');
  }
  box?.focus();
  const what = note ? 'note' : 'message';
  const hint = !text ? 'No note to copy: connect without one.'
    : `${copied ? `Your ${what} is copied` : `Copy the ${what} from the dashboard`}. ${box ? 'Check the box, paste if empty, and send.' : note ? 'Click Connect (may be under More), Add a note, paste.' : 'Open the message box and paste.'}`;
  return { kind: what, hint };
}

async function sendGmail(_job, dry) {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const btn = document.querySelector('div[role="button"][data-tooltip^="Send"]');
  if (!btn) return { status: 'failed', error: 'Gmail Send button not found (signed in?)' };
  if (dry) return { status: 'tested', error: 'Dry run: filled, not sent' };
  btn.click();
  for (let i = 0; i < 20; i++) {
    await wait(500);
    if (document.body.innerText.includes('Message sent')) return { status: 'sent', counted: true };
  }
  return { status: 'check', counted: true, error: 'Clicked Send, no confirmation. Check Sent folder.' };
}

async function sendLinkedIn(job, dry) {
  try {
  const wait = (ms) => new Promise((r) => setTimeout(r, ms));
  const fail = (error) => ({ status: 'failed', error });
  const main = document.querySelector('main section');
  if (!main) return fail('Profile did not load (signed in?)');
  // LinkedIn can render popups inside shadow roots, which querySelectorAll skips
  const deep = (sel, root = document) => [...root.querySelectorAll(sel),
    ...[...root.querySelectorAll('*')].filter((n) => n.shadowRoot).flatMap((n) => deep(sel, n.shadowRoot))];
  const until = async (get) => { for (let i = 0; i < 30; i++) { const r = get(); if (r) return r; await wait(500); } };
  const label = (b) => (b.getAttribute('aria-label') || b.innerText || '').trim();
  const find = (re, root = main) => (root ? deep('button, a, [role="button"]', root) : []).find((b) => re.test(label(b)));
  const type = (box, text) => {
    box.focus();
    if (box.matches('textarea, input')) {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(box), 'value').set.call(box, text);
      box.dispatchEvent(new Event('input', { bubbles: true }));
    } else document.execCommand('insertText', false, text);
  };
  const finish = async (box, send, status) => {
    if (!send || send.disabled) return fail('Send button not available');
    if (dry) return { status: 'tested', error: 'Dry run: filled, not sent' };
    send.click(); await wait(3000);
    const gone = !box?.isConnected || !(box.value ?? box.innerText).trim();
    return gone ? { status, counted: true } : { status: 'check', counted: true, error: 'Clicked Send, verify on LinkedIn' };
  };
  const message = async (inmail) => {
    const sel = '.msg-form__contenteditable, [role="textbox"][contenteditable="true"]';
    const before = new Set(deep(sel));
    const open = find(/^message( |$)/i);
    if (!open) return inmail ? null : fail('Stopped: no Message button on the profile');
    open.click();
    const first = (job.name || '').split(' ')[0].toLowerCase();
    // The chat panel is the nearest ancestor that names the recipient and no other chat box
    const forPerson = (box) => {
      for (let n = box; n && n !== document.body; n = n.parentNode || n.host) {
        if (n.querySelectorAll?.(sel).length > 1) return false;
        if (first && n.textContent?.toLowerCase().includes(first)) return true;
      }
      return false;
    };
    const box = await until(() => deep(sel).find((b) => b.getClientRects().length && forPerson(b)));
    if (!box) {
      const all = deep(sel);
      if (inmail) return null;
      return fail(`Stopped after clicking Message: ${all.length} text boxes (${all.filter((b) => !before.has(b)).length} new), none matched "${first}"`);
    }
    const form = box.closest('form') || box.getRootNode();
    const subject = form.querySelector('input[name="subject"]');
    if (!!subject !== inmail) return inmail ? null : fail('This opened InMail. Tick the InMail box to use it.');
    if (box.innerText.trim()) return fail('Chat box already has a draft');
    if (subject) type(subject, `Question about ${job.company}`);
    type(box, job.message); await wait(1500);
    if (!box.innerText.trim()) return fail('Stopped: the box opened but the text did not go in');
    return finish(box, form.querySelector('.msg-form__send-button') || find(/^send$/i, form), 'sent');
  };

  if (/(^|\s)1st(\s|$)/.test(main.innerText)) return await message(false);
  if (find(/^pending/i)) return { status: 'waiting', error: 'Invitation pending' };
  if (job.mode === 'accept') return { status: 'waiting', error: 'Not accepted yet' };
  if (job.inmail) {
    const r = await message(true);
    if (r) return r;
    deep('.msg-overlay-bubble-header__control--close-btn, button[aria-label^="Close your"]')[0]?.click();
  }
  const re = /^(invite .* to connect|connect)$/i;
  let connect = find(re);
  if (!connect) {
    find(/^more( actions)?$/i)?.click();
    // The menu sits outside the profile card. Anchor on one of its own items so
    // a Connect button in the sidebar (another person) can never be picked.
    connect = await until(() => {
      const anchor = deep('*').find((n) => !n.children.length && /^(send profile in a message|save to pdf|about this (member|profile))$/i.test(n.textContent.trim()) && n.getClientRects().length);
      for (let box = anchor?.parentElement, i = 0; box && i < 6; box = box.parentElement, i++) {
        const item = [...box.querySelectorAll('*')].find((n) => !n.children.length && n.textContent.trim() === 'Connect');
        if (item) return item.closest('[role="menuitem"], [role="button"], button, a, li') || item;
      }
    });
  }
  if (!connect) return fail('No Connect option on this profile');
  connect.click(); await wait(2000);
  if (!job.note) return finish(null, find(/^send without a note$/i, document), 'waiting');
  find(/add a (free )?note/i, document)?.click(); await wait(1000);
  const box = await until(() => deep('textarea[name="message"]')[0]);
  if (!box) return fail('No note box (monthly note limit?). Clear the note to connect without one.');
  type(box, job.note); await wait(1000);
  return finish(box, find(/^send( invitation)?$/i, box.closest('[role="dialog"]') || box.getRootNode()), 'waiting');
  } catch (e) {
    return { status: 'check', error: `Script error: ${e.message}` };
  }
}
