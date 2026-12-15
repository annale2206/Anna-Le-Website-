// api/_vertex.js  (helper, not a route: files starting with _ don't count
// toward Vercel's 12-function limit)
//
// Makes the films with Google Veo on Vertex AI (Google Cloud), so they are
// paid from the Google Cloud credit instead of Replicate.
//
// SETUP (Vercel → Settings → Environment Variables):
//   GOOGLE_SERVICE_ACCOUNT_JSON  the whole JSON key file of a Google Cloud
//                                service account with the "Vertex AI User" role
//   VIDEO_PROVIDER               optional: 'replicate' switches back to Replicate
//   GOOGLE_VEO_MODEL             optional, default 'veo-3.1-fast-generate-001'
//   GOOGLE_VEO_LOCATION          optional, default 'us-central1'
// Nothing to install: the sign-in to Google is done with Node's own crypto.
//
// How a film is made:
//   startFilm()  → asks Veo to start (predictLongRunning) → an operation name
//   checkFilm()  → asks how it is going (fetchPredictOperation). When it is
//                  done, Veo sends the video itself (no Cloud Storage bucket is
//                  set), and it is saved to Vercel Blob so the page gets a URL.

import crypto from 'crypto';
import { put } from '@vercel/blob';

const MODEL = process.env.GOOGLE_VEO_MODEL || 'veo-3.1-fast-generate-001';
const LOCATION = process.env.GOOGLE_VEO_LOCATION || 'us-central1';

let key = null;
function serviceAccount() {
  if (key) return key;
  const raw = process.env.GOOGLE_SERVICE_ACCOUNT_JSON;
  if (!raw) return null;
  try { key = JSON.parse(raw); } catch (e) { return null; }
  if (!key.client_email || !key.private_key || !key.project_id) { key = null; return null; }
  return key;
}

// use Google for films when the key is set (VIDEO_PROVIDER=replicate turns it off)
export function useGoogle() {
  return process.env.VIDEO_PROVIDER !== 'replicate' && !!serviceAccount();
}

// ---- sign in as the service account (OAuth JWT bearer), cached for ~55 min ----
let cached = { token: null, until: 0 };
const b64url = b => Buffer.from(b).toString('base64').replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
async function accessToken() {
  if (cached.token && Date.now() < cached.until) return cached.token;
  const sa = serviceAccount();
  const now = Math.floor(Date.now() / 1000);
  const head = b64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }));
  const body = b64url(JSON.stringify({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/cloud-platform',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  }));
  const sig = b64url(crypto.createSign('RSA-SHA256').update(`${head}.${body}`).sign(sa.private_key));
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${head}.${body}.${sig}` }),
  });
  const d = await r.json();
  if (!r.ok || !d.access_token) throw new Error('Google sign-in failed: ' + (d.error_description || d.error || r.status));
  cached = { token: d.access_token, until: Date.now() + Math.max(60, (d.expires_in || 3600) - 300) * 1000 };
  return cached.token;
}

const base = (model = MODEL) => `https://${LOCATION}-aiplatform.googleapis.com/v1/projects/${serviceAccount().project_id}/locations/${LOCATION}/publishers/google/models/${model}`;

async function google(path, payload, model) {
  const r = await fetch(base(model) + path, {
    method: 'POST',
    headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  });
  const text = await r.text();
  let d; try { d = JSON.parse(text); } catch (e) { d = { raw: text.slice(0, 300) }; }
  if (!r.ok) throw new Error(`Veo ${r.status}: ${(d.error && d.error.message) || d.raw || 'request failed'}`);
  return d;
}

// the portrait (an https URL or a data: URL) → { bytesBase64Encoded, mimeType }
async function imagePart(image) {
  const m = /^data:(image\/(?:jpeg|png|webp));base64,(.+)$/.exec(image);
  if (m) return { bytesBase64Encoded: m[2], mimeType: m[1] };
  const r = await fetch(image);
  if (!r.ok) throw new Error('could not read the portrait (' + r.status + ')');
  let type = (r.headers.get('content-type') || 'image/png').split(';')[0].trim();
  if (!/^image\/(jpeg|png|webp)$/.test(type)) type = 'image/png';
  return { bytesBase64Encoded: Buffer.from(await r.arrayBuffer()).toString('base64'), mimeType: type };
}

// start a film → an id the page can poll with /api/prediction?id=...
// model / resolution: the studio page (artist's own films) asks for full Veo 3.1 at 1080p
export async function startFilm({ image, prompt, seconds, aspectRatio, negativePrompt, model, resolution }) {
  const d = await google(':predictLongRunning', {
    instances: [{ prompt, image: await imagePart(image) }],
    parameters: {
      aspectRatio, durationSeconds: seconds, resolution: resolution || '720p',
      generateAudio: false, sampleCount: 1, personGeneration: 'allow_adult',
      resizeMode: 'crop', negativePrompt,
    },
  }, model);
  if (!d.name) throw new Error('Veo did not return an operation');
  return 'g~' + b64url(d.name);          // ids from Google start with g~
}

export const isGoogleId = id => typeof id === 'string' && /^g~[A-Za-z0-9_-]{20,600}$/.test(id);

// how is the film going? → { status: 'processing' | 'succeeded' | 'failed', output, error }
export async function checkFilm(id) {
  const name = Buffer.from(id.slice(2).replace(/-/g, '+').replace(/_/g, '/'), 'base64').toString();
  if (!/^projects\/[^/]+\/locations\/[^/]+\/publishers\/google\/models\/[^/]+\/operations\/[A-Za-z0-9-]+$/.test(name))
    return { status: 'failed', output: null, error: 'bad id' };
  // ask the same model that made the film (the studio uses full Veo 3.1, the gallery Veo 3.1 Fast)
  const d = await google(':fetchPredictOperation', { operationName: name }, name.split('/models/')[1].split('/')[0]);
  if (!d.done) return { status: 'processing', output: null, error: null };
  if (d.error) return { status: 'failed', output: null, error: d.error.message || 'Veo failed' };
  const v = d.response && d.response.videos && d.response.videos[0];
  if (!v) {
    const why = (d.response && d.response.raiMediaFilteredReasons || []).join('; ');
    return { status: 'failed', output: null, error: 'Veo made no video' + (why ? ': ' + why : ' (safety filter)') };
  }
  if (v.gcsUri && !v.bytesBase64Encoded) return { status: 'failed', output: null, error: 'video went to Cloud Storage: ' + v.gcsUri };
  // save the video to Vercel Blob so the page (and the archive) get a normal URL
  const opId = name.split('/').pop();
  const blob = await put(`identity-machine/veo/${opId}.mp4`, Buffer.from(v.bytesBase64Encoded, 'base64'), {
    access: 'public', contentType: v.mimeType || 'video/mp4', addRandomSuffix: false, allowOverwrite: true,
  });
  return { status: 'succeeded', output: blob.url, error: null };
}

// ---- words for the wait (Dec 2026) -------------------------------------------
// While a visitor's portrait and film are being made, the gallery kiosk shows
// writing about the words they typed: a dictionary-style definition, a short
// poem and one line on what the wish says. Written by Gemini on Google Cloud
// (same key and credit as the films; a fraction of a cent each).
// GOOGLE_TEXT_MODEL picks the model; otherwise the first of these that answers.
const TEXT_MODELS = (process.env.GOOGLE_TEXT_MODEL || 'gemini-2.5-flash,gemini-3-flash-preview,gemini-2.5-flash-lite')
  .split(',').map(s => s.trim()).filter(Boolean);
let textModel = null;      // the one that worked last time

export async function writeVerse(words, timeoutMs = 9000, question = '') {
  if (!serviceAccount() || !words) return null;
  const q = String(question || 'who are you becoming?').replace(/["\n]/g, ' ').slice(0, 140);
  const prompt =
    'A visitor at an art installation about identity, the future self and AI was asked "' + q + '" and typed: "' + words + '".\n' +
    'Write, in English, warm and dignified, never mocking, never repeating stereotypes about race, gender or looks ' +
    '(if the words include such things, gently turn toward the person\'s hopes instead):\n' +
    '1. "word": the key word or short phrase of their wish (1 to 3 words, lowercase).\n' +
    '2. "pos": its part of speech, abbreviated like a dictionary (n., v., adj.).\n' +
    '3. "definition": a poetic dictionary definition of that word as if it were defined by this visitor\'s wish (max 22 words).\n' +
    '4. "poem": a short free-verse poem about becoming this, 4 lines, each line max 9 words, no title.\n' +
    '5. "reading": one sentence (max 20 words) on what this wish says about the person, addressed as "you".\n' +
    'Return only JSON with keys word, pos, definition, poem (array of 4 strings), reading.';
  const body = {
    contents: [{ role: 'user', parts: [{ text: prompt }] }],
    generationConfig: { temperature: 0.9, maxOutputTokens: 400, responseMimeType: 'application/json',
      thinkingConfig: { thinkingBudget: 0 } },
  };
  const deadline = Date.now() + timeoutMs;
  const order = textModel ? [textModel, ...TEXT_MODELS.filter(m => m !== textModel)] : TEXT_MODELS;
  for (const m of order) {
    const left = deadline - Date.now();
    if (left < 800) break;
    try {
      const ctl = new AbortController(); const t = setTimeout(() => ctl.abort(), left);
      let r = await fetch(`https://aiplatform.googleapis.com/v1/projects/${serviceAccount().project_id}/locations/global/publishers/google/models/${m}:generateContent`, {
        method: 'POST', signal: ctl.signal,
        headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (r.status === 400) {                      // an older model may not know thinkingConfig: try once without it
        const b2 = JSON.parse(JSON.stringify(body)); delete b2.generationConfig.thinkingConfig;
        r = await fetch(r.url, { method: 'POST', signal: ctl.signal,
          headers: { Authorization: 'Bearer ' + await accessToken(), 'Content-Type': 'application/json' }, body: JSON.stringify(b2) });
      }
      clearTimeout(t);
      if (!r.ok) { console.warn('[verse]', m, r.status); continue; }
      const d = await r.json();
      const text = (((d.candidates || [])[0] || {}).content || {}).parts?.map(p => p.text || '').join('') || '';
      const v = JSON.parse(text.replace(/^```(?:json)?|```$/g, '').trim());
      const clip = (s, n) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, n);
      const out = {
        word: clip(v.word, 40).toLowerCase(), pos: clip(v.pos, 8), definition: clip(v.definition, 200),
        poem: (Array.isArray(v.poem) ? v.poem : String(v.poem || '').split('\n')).map(l => clip(l, 80)).filter(Boolean).slice(0, 6),
        reading: clip(v.reading, 200),
      };
      if (!out.definition && !out.poem.length) continue;
      textModel = m;
      return out;
    } catch (e) { console.warn('[verse]', m, e.message); }
  }
  return null;
}
