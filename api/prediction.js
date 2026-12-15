// api/prediction.js
//
// Checks on a Replicate job started by generate-persona.js or generate-video.js.
// The identity machine page calls  GET /api/prediction?id=<id>  every few
// seconds until status is "succeeded" (or "failed"/"canceled").
//
// Returns: { status, output, error }
//   output is a single URL string (first image for InstantID, the video for Kling)

import Replicate from 'replicate';
import { hasValidToken } from './_auth.js';
import { isGoogleId, checkFilm } from './_vertex.js';

// 60 s: a finished Google film is saved to Vercel Blob during this call
export const config = { maxDuration: 60 };

export default async function handler(req, res) {
  // only visitors who entered the access code on the page get a valid pass
  if (!hasValidToken(req)) {
    return res.status(401).json({ error: 'locked: enter the access code first' });
  }

  const id = req.query && req.query.id;
  // films made on Google Cloud (see _vertex.js) have ids starting with g~
  if (isGoogleId(id)) {
    try {
      res.setHeader('Cache-Control', 'no-store');
      return res.status(200).json(await checkFilm(id));
    } catch (err) {
      return res.status(500).json({ error: err.message });
    }
  }
  if (!id || !/^[a-z0-9]+$/i.test(id)) {
    return res.status(400).json({ error: 'Missing or invalid id' });
  }
  if (!process.env.REPLICATE_API_TOKEN) {
    return res.status(500).json({ error: 'REPLICATE_API_TOKEN is not set in this project\'s environment variables yet.' });
  }
  try {
    const replicate = new Replicate();
    const p = await replicate.predictions.get(id);
    const output = Array.isArray(p.output) ? p.output[0] : p.output;
    res.setHeader('Cache-Control', 'no-store');
    return res.status(200).json({ status: p.status, output: output || null, error: p.error || null });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
