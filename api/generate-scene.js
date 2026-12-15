// api/generate-scene.js
//
// Experiment 02 (experiment-rain.html), in two steps so Anna can approve the
// picture before paying for animation:
//
//   step 'image'  →  Google Nano Banana 2 makes a 16:9 still from the prompt
//   step 'film'   →  Google Veo 3.1 Fast animates that approved still (8 s)
//
// Both start the job and return { id } right away; the page polls
// /api/prediction?id=... (the same route the identity machine uses).
// Same REPLICATE_API_TOKEN and the same access pass (_auth.js) as the
// identity machine, so nobody can spend the credits without the code.
// ─────────────────────────────────────────────────────────────────────────

import Replicate from 'replicate';
import { hasValidToken } from './_auth.js';

export const config = { maxDuration: 30 };   // only starts the job

const IMAGE_MODEL = 'google/nano-banana-2';
const VIDEO_MODEL = 'google/veo-3.1-fast';
const IMAGE_RESOLUTION = '2K';
const VIDEO_RESOLUTION = '720p';
const SECONDS = 8;                           // Veo makes 4, 6 or 8 seconds

export default async function handler(req, res) {
  if (!hasValidToken(req)) {
    return res.status(401).json({ error: 'locked: enter the access code first' });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Use POST' });
  }
  if (!process.env.REPLICATE_API_TOKEN) {
    return res.status(500).json({ error: 'REPLICATE_API_TOKEN is not set in this project\'s environment variables yet.' });
  }

  const { step, prompt, image, sound } = req.body || {};
  const text = String(prompt || '').trim().slice(0, 2000);
  if (text.length < 10) return res.status(400).json({ error: 'Write a longer prompt' });

  try {
    const replicate = new Replicate();
    let prediction;

    if (step === 'film') {
      // the approved still: a hosted image (Replicate's, or one on this site)
      // or an image uploaded on the page (sent as a JPEG/PNG data URL)
      const hosted = typeof image === 'string' && /^https:\/\//.test(image) && image.length <= 2000;
      const uploaded = typeof image === 'string' && /^data:image\/(jpeg|png);base64,/.test(image) && image.length <= 4000000;
      if (!hosted && !uploaded) {
        return res.status(400).json({ error: 'Make, choose or upload an image first' });
      }
      prediction = await replicate.predictions.create({
        model: VIDEO_MODEL,
        input: {
          image,                               // first frame = the approved still
          prompt: text + ' Keep exactly the same art style, room, person, objects and light as this first frame.',
          duration: SECONDS,
          resolution: VIDEO_RESOLUTION,
          aspect_ratio: '16:9',
          generate_audio: sound !== false,
          negative_prompt: 'text, captions, watermark, distorted hands, extra fingers, warped face'
        }
      });
    } else {
      prediction = await replicate.predictions.create({
        model: IMAGE_MODEL,
        input: {
          prompt: text + ' Photorealistic, cinematic still, no text, no watermark.',
          resolution: IMAGE_RESOLUTION,
          aspect_ratio: '16:9',
          output_format: 'jpg'
        }
      });
    }
    return res.status(200).json({ id: prediction.id, status: prediction.status });
  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
