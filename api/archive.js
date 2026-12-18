// api/archive.js
//
// Keeps a permanent copy of every film the identity machine makes.
// Replicate deletes its files after one hour, so as soon as a film part is
// finished, the page sends its link here and this route copies the file into
// your own Vercel Blob storage, in a folder per day and per visitor:
//
//   identity-machine/videos/2026-10-07/1430-k3x9/part-1.mp4
//   identity-machine/videos/2026-10-07/1430-k3x9/part-2.mp4
//   identity-machine/videos/2026-10-07/1430-k3x9/info.json   (their words + EEG summary)
// The two-person machine saves each participant's parts in a/ and b/, and
// info.json then also records how long the pair was in sync.
//
// Only visitors who ticked "save my film" on the words screen are archived.
//
// SETUP (once): Vercel dashboard → your project → Storage → Create → Blob →
// connect it to this project. That adds BLOB_READ_WRITE_TOKEN automatically.
// To see the files: Vercel dashboard → Storage → your Blob store → Browser.
//
// GALLERY COLLECTION (Dec 2026): when identity-machine-gallery.html saves a
// film it also sends collection: true. Each saved part (and the visitor's
// words) is then added to a list in Upstash Redis (same KV_REST_API_URL /
// TOKEN as the stats), and collection.html reads that list:
//   GET /api/archive → { films: [ { day, id, t, pair, words, state, people:{ a:[urls], b:[urls] } } ] }
// The list only grows; nothing is ever deleted from Blob by this route.
// ─────────────────────────────────────────────────────────────────────────

import { put, del, list } from '@vercel/blob';
import { Redis } from '@upstash/redis';
import { hasValidToken, accessCode, soloCode, sameCode } from './_auth.js';
import { coinState } from './_coin.js';
import { cleanVisitorWords } from './_words.js';

export const config = { maxDuration: 60 };

const FOLDER = 'identity-machine/videos';
// only copy files that come from Replicate, so this route can't be used to
// store anything else
const FROM_REPLICATE = /^https:\/\/([a-z0-9-]+\.)*replicate\.delivery\//i;
const FROM_OUR_BLOB = /^https:\/\/[a-z0-9]+\.public\.blob\.vercel-storage\.com\/identity-machine\/veo\/[A-Za-z0-9-]+\.mp4$/i;
const MAX_BYTES = 60 * 1024 * 1024;

const COLLECTION = 'im:collection';
const redis = (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN)
  ? new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN })
  : null;
async function addToCollection(entry) {
  if (!redis) return;
  try { await redis.rpush(COLLECTION, JSON.stringify(entry)); } catch (e) { /* the wall is optional */ return; }
  if (entry.kind === 'video') { try { await keepOnlyNewest(); } catch (e) { console.warn('[archive] prune', e.message); } }
}

// PRIVACY: only the newest KEEP_VISITORS visitors are kept (20 by default, COLLECTION_KEEP in
// Vercel changes it). When visitor 21 arrives, visitor 1's film and record are DELETED from
// Blob storage and removed from the list, for good. Same for 22 → 2, and so on.
const KEEP_VISITORS = Math.max(1, Number(process.env.COLLECTION_KEEP) || 20);
const rawRedis = (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN)
  ? new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN, automaticDeserialization: false })
  : null;
async function keepOnlyNewest() {
  if (!rawRedis) return;
  const raw = await rawRedis.lrange(COLLECTION, 0, -1) || [];
  const visitors = new Map();   // day/id → { t, raws: [], urls: [] }
  for (const x of raw) {
    let e; try { e = JSON.parse(x); } catch (err) { continue; }
    if (!e || !e.day || !e.id) continue;
    const key = e.day + '/' + e.id;
    const v = visitors.get(key) || { day: e.day, id: e.id, t: 0, raws: [], urls: [], hasFilm: false };
    v.raws.push(x);
    if (e.kind === 'video' && e.url) { v.urls.push(e.url); v.hasFilm = true; v.t = Math.max(v.t, Number(e.t) || 0); }
    visitors.set(key, v);
  }
  const withFilm = [...visitors.values()].filter(v => v.hasFilm).sort((a, b) => b.t - a.t);
  const old = withFilm.slice(KEEP_VISITORS);
  for (const v of old) {
    const urls = [...v.urls];
    try {   // the visitor's record folder (info.json)
      const l = await list({ prefix: `${FOLDER}/${v.day}/${v.id}/` });
      for (const b of l.blobs || []) urls.push(b.url);
    } catch (e) {}
    const ours = urls.filter(u => /\.public\.blob\.vercel-storage\.com\//.test(u));
    if (ours.length) { try { await del(ours); } catch (e) { console.warn('[archive] delete', e.message); } }
    for (const x of v.raws) await rawRedis.lrem(COLLECTION, 0, x);
  }
}

// the saved films, one entry per visitor (or pair), oldest first
async function listCollection() {
  if (!redis) return { films: [], error: 'Upstash Redis is not connected' };
  const raw = await redis.lrange(COLLECTION, 0, -1);
  const byVisitor = new Map();
  for (const x of raw || []) {
    let e; try { e = typeof x === 'string' ? JSON.parse(x) : x; } catch (err) { continue; }
    if (!e || !e.day || !e.id) continue;
    const key = e.day + '/' + e.id;
    let v = byVisitor.get(key);
    if (!v) { v = { day: e.day, id: e.id, t: Number(e.t) || 0, pair: false, words: {}, state: {}, parts: { a: {}, b: {} } }; byVisitor.set(key, v); }
    if (e.kind === 'video') {
      const p = e.person === 'b' ? 'b' : 'a';
      v.parts[p][Math.max(1, Number(e.part) || 1)] = e.url;
      v.t = Math.max(v.t, Number(e.t) || 0);
    } else if (e.kind === 'info') {
      v.pair = !!e.pair; v.words = e.words || {}; v.state = e.state || {};
    }
  }
  const inOrder = obj => Object.keys(obj).map(Number).sort((x, y) => x - y).map(n => obj[n]);
  const films = [...byVisitor.values()]
    .map(v => ({ day: v.day, id: v.id, t: v.t, pair: v.pair, words: v.words, state: v.state,
                 people: { a: inOrder(v.parts.a), b: inOrder(v.parts.b) } }))
    .filter(v => v.people.a.length || v.people.b.length)
    .sort((x, y) => x.t - y.t);
  return { films };
}

export default async function handler(req, res) {
  if (!hasValidToken(req)) return res.status(401).json({ error: 'locked' });
  if (req.method === 'GET') {
    res.setHeader('Cache-Control', 'no-store');
    // ?coin=1 → only the NEW MEDIA COIN count (the kiosk asks for this often)
    if (req.query && req.query.coin) return res.status(200).json({ coin: await coinState() });
    try { return res.status(200).json({ ...(await listCollection()), coin: await coinState(), now: Date.now() }); }
    catch (err) { return res.status(200).json({ films: [], error: err.message }); }
  }
  if (req.method !== 'POST') return res.status(405).json({ error: 'Use GET or POST' });

  // START THE WALL AGAIN: { kind: 'restart-collection', code: <both access codes, one after the other> }
  // The list is moved to im:collection:old-<time> (nothing is deleted: the films stay in
  // Blob and the old list can be put back), so the collection screens start empty.
  if ((req.body || {}).kind === 'restart-collection') {
    if (!sameCode(String(req.body.code || ''), soloCode() + accessCode())) return res.status(403).json({ error: 'wrong code' });
    if (!redis) return res.status(200).json({ ok: false, error: 'Upstash Redis is not connected' });
    const n = await redis.llen(COLLECTION);
    if (!n) return res.status(200).json({ ok: true, moved: 0 });
    const backup = COLLECTION + ':old-' + new Date().toISOString().replace(/[:.]/g, '-');
    await redis.rename(COLLECTION, backup);
    return res.status(200).json({ ok: true, moved: n, backup });
  }
  if (!process.env.BLOB_READ_WRITE_TOKEN) {
    return res.status(200).json({ ok: false, error: 'Blob storage is not connected yet (see setup notes in api/archive.js)' });
  }

  const { kind, visitorId, day, part, url, info, person, collection } = req.body || {};
  // visitor folder name like "1430-k3x9", day like "2026-10-07"
  if (!/^[0-9]{4}-[a-z0-9]{4,8}$/.test(String(visitorId)) || !/^\d{4}-\d{2}-\d{2}$/.test(String(day))) {
    return res.status(400).json({ error: 'bad visitor id' });
  }
  const base = `${FOLDER}/${day}/${visitorId}`;

  try {
    if (kind === 'video') {
      const n = Math.max(1, Math.min(9, Number(part) || 1));
      // a film made on Google Cloud is already in this Blob store: keep it where it is
      if (FROM_OUR_BLOB.test(String(url))) {
        if (collection) await addToCollection({ kind: 'video', day, id: visitorId, person: person === 'b' ? 'b' : 'a', part: n, url: String(url), t: Date.now() });
        return res.status(200).json({ ok: true, url: String(url) });
      }
      if (!FROM_REPLICATE.test(String(url))) return res.status(400).json({ error: 'not a Replicate file' });
      const r = await fetch(url);
      if (!r.ok) throw new Error('could not download the video: ' + r.status);
      const buf = Buffer.from(await r.arrayBuffer());
      if (buf.length > MAX_BYTES) throw new Error('video too large');
      // two-person machine: each participant's film goes in their own subfolder (a/ or b/)
      const sub = person === 'a' || person === 'b' ? `${person}/` : '';
      const blob = await put(`${base}/${sub}part-${n}.mp4`, buf, {
        access: 'public', contentType: 'video/mp4', addRandomSuffix: false, allowOverwrite: true,
      });
      if (collection) await addToCollection({ kind: 'video', day, id: visitorId, person: person === 'b' ? 'b' : 'a', part: n, url: blob.url, t: Date.now() });
      return res.status(200).json({ ok: true, url: blob.url });
    }

    if (kind === 'info') {
      const i = info || {};
      const one = p => {
        p = p || {};
        return {
          question: String(p.question || '').slice(0, 140),   // the question the visitor was asked
          words: cleanVisitorWords(p.words),
          state: String(p.state || '').slice(0, 60),
          reading: String(p.meta || '').slice(0, 200),
          baseline: p.personal ? 'personal' : 'typical',
          // real headband or simulated signal (simulated visits should be left out of the research)
          source: String(p.source || '').slice(0, 24),
          // alpha with eyes closed ÷ alpha with eyes open, from the baseline (above 1 = alpha rose)
          eyesClosedAlpha: Number.isFinite(Number(p.eyesClosedAlpha)) && p.eyesClosedAlpha !== null ? Math.round(Number(p.eyesClosedAlpha) * 100) / 100 : null,
          // EEG while writing: how much of the pauses between words was used
          writing: p.writing ? { used: !!p.writing.used, pauseSeconds: Math.round(Number(p.writing.pauseSeconds || 0) * 10) / 10,
                                 pauses: Math.round(Number(p.writing.pauses || 0)), writingSeconds: Math.round(Number(p.writing.writingSeconds || 0)) } : null,
          parts: (Array.isArray(p.parts) ? p.parts : []).slice(0, 9).map(x => ({
            band: String(x.band || '').slice(0, 10),
            change: Math.round(Number(x.change || 0) * 100) / 100,
          })),
        };
      };
      const num = v => Math.round(Number(v || 0) * 1000) / 1000;
      const record = i.pair
        ? { time: new Date().toISOString(), pair: true, a: one(i.a), b: one(i.b),
            sync: i.sync ? { seconds: num(i.sync.seconds), fraction: num(i.sync.fraction), moments: Math.round(Number(i.sync.moments || 0)),
                             peak: num(i.sync.peak), mean: num(i.sync.mean), level: String(i.sync.level || '').slice(0, 12) } : null }
        : { time: new Date().toISOString(), ...one(i) };
      const blob = await put(`${base}/info.json`, JSON.stringify(record, null, 2), {
        access: 'public', contentType: 'application/json', addRandomSuffix: false, allowOverwrite: true,
      });
      if (collection) {
        await addToCollection(record.pair
          ? { kind: 'info', day, id: visitorId, t: Date.now(), pair: true,
              words: { a: record.a.words, b: record.b.words }, state: { a: record.a.state, b: record.b.state } }
          : { kind: 'info', day, id: visitorId, t: Date.now(), pair: false,
              words: { a: record.words }, state: { a: record.state } });
      }
      return res.status(200).json({ ok: true, url: blob.url });
    }

    return res.status(400).json({ error: 'unknown kind' });
  } catch (err) {
    // never interrupt the visitor's experience because of the archive
    return res.status(200).json({ ok: false, error: err.message });
  }
}
