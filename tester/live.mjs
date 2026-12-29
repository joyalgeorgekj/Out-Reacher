// Calls the REAL services to show which ones work. Sends nothing to anyone.
import { fetchLaunchHN, fetchSecFormD, fetchUkCompaniesHouse, fetchIndiaMCA } from '../src/lib/sources.mjs';
const json = async (u) => { const r = await fetch(u); if (!r.ok) throw new Error(r.status); return r.json(); };
const checks = {
  'YC hiring (has industry)': async () => (await json('https://yc-oss.github.io/api/companies/hiring.json')).filter((c) => c.industry).length,
  'Launch HN': async () => (await fetchLaunchHN(50)).length,
  'SEC Form D': async () => (await fetchSecFormD(7, 10)).length,
  'UK Companies House': async () => (await fetchUkCompaniesHouse(14, 10)).length,
  'India MCA': async () => (await fetchIndiaMCA(10)).length,
  'Gemini key': async () => (await json(`https://generativelanguage.googleapis.com/v1beta/models?key=${process.env.GEMINI_API_KEY}`)).models.length,
};
for (const [name, check] of Object.entries(checks)) {
  try { const n = await check(); console.log(n ? 'OK   ' : 'EMPTY', name, n); }
  catch (e) { console.log('FAIL ', name, e.message); }
}
