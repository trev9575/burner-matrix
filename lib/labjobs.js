// What the lab keeps for each lab request (lab-jobs.json, by request id): who's on it, which stand and when, the ATCs planned, and where the
// customer's appliances are. The request itself isn't touched, so nobody is emailed about it.
'use strict';
const crypto = require('crypto');
const line = (v, n) => String(v ?? '').replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, n), day = v => /^\d{4}-\d{2}-\d{2}$/.test(String(v || '')) ? v : '';
const uid = v => /^[a-f0-9]{8}$/.test(String(v || '')) ? v : crypto.randomBytes(4).toString('hex');
// -> { job } or { error }. atcOf(id) = the combination, or undefined
function clean(b, old, atcOf) {
  const had = new Map(((old && old.plan) || []).map(x => [x.id, x])), plan = [], apps = [], seen = new Set();
  for (const p of (Array.isArray(b.plan) ? b.plan : []).slice(0, 100)) { const o = had.get(p && p.id), a = atcOf(String((p && p.atcId) || '')); if (!a && !(o && o.atcId === p.atcId)) return { error: 'One of those ATCs was deleted. Take it off the plan and try again.' };
    const atcId = String(p.atcId); if (seen.has(atcId)) continue; seen.add(atcId); plan.push({ id: uid(p.id), atcId, code: a ? a.code : o.code, burner: a ? a.burner : o.burner, note: line(p.note, 200) }); }
  for (const x of (Array.isArray(b.apps) ? b.apps : []).slice(0, 20)) { const r = { id: uid(x && x.id), model: line(x && x.model, 200), got: day(x && x.got), loc: line(x && x.loc, 100), disp: ['return', 'scrap'].includes(x && x.disp) ? x.disp : '', out: day(x && x.out), note: line(x && x.note, 300) };
    if (!r.model) { if (r.got || r.loc || r.out || r.note) return { error: 'Enter the model of each appliance' }; continue; } if (r.out && !r.got) return { error: `${r.model}: enter the day it arrived` }; if (r.out && r.out < r.got) return { error: `${r.model}: it can’t leave before it arrived` }; apps.push(r); }
  return { job: { tech: line(b.tech, 80), stand: line(b.stand, 60), due: day(b.due), plan, apps } };
}
module.exports = { clean };
