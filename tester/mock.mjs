// Replaces the internet for tests: nothing leaves your machine
import fs from 'node:fs';
const real = globalThis.fetch;
const co = (name, industry) => ({ name, industry, subindustry: industry, status: 'Active', team_size: 3, batch: 'S26', one_liner: `${name} tool`, url: `https://www.ycombinator.com/companies/${name}`, website: `https://${name}.example`, launched_at: Date.now() / 1000 });
globalThis.fetch = async (u, o) => {
  u = String(u);
  if (u.startsWith('http://localhost')) return real(u, o);
  if (u.includes('hiring.json')) return Response.json([co('Acme', 'B2B'), co('Bolt', 'B2B'), co('Pill', 'Healthcare')]);
  if (u.includes('all.json')) return Response.json([co('Hopper', 'Fintech')]);
  if (u.includes('algolia')) return Response.json({ hits: [{ title: 'Launch HN: Hopper (YC S26)', objectID: '1' }] });
  if (u.includes('search-index')) return Response.json({ hits: { hits: [] } });
  if (u.includes('api.github.com')) { fs.appendFileSync('issues.log', JSON.parse(o.body).body); return new Response('{}', { status: 201 }); }
  if (u.includes('generativelanguage')) return Response.json({ candidates: [{ content: { parts: [{ text: '{"subject":"Hi","message":"I saw your tool and built something close to it","note":"short note"}' }] } }] });
  return new Response('<a href="mailto:asha@acme.example">mail</a>');
};
