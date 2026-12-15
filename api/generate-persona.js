// api/generate-persona.js
//
// Screen 2 of the identity machine: takes the visitor's captured selfie and
// restyles it into a synthetic portrait, using the brain-reading prompt from
// the page.
//
// MODEL (Oct 2026): Google Nano Banana 2 on Replicate: higher resolution
// (up to 4K) and better at keeping the person recognizable than InstantID.
// Same REPLICATE_API_TOKEN as before, already set in Vercel.
//
// To go back to InstantID, restore the previous version of this file from
// git:   git checkout d411dd2 -- api/generate-persona.js
//
// ASYNC: this route only STARTS the job and returns { id } right away.
// The page then checks /api/prediction?id=... until the image is ready,
// so Vercel never times out.
// ─────────────────────────────────────────────────────────────────────────

import Replicate from 'replicate';
import { hasValidToken } from './_auth.js';
import { chargePortrait, canSpend } from './_coin.js';
import { writeVerse } from './_vertex.js';
import { cleanVisitorWords } from './_words.js';

export const config = {
  maxDuration: 30, // only starts the job
};

const MODEL = 'google/nano-banana-2';

// Settings you can change:
//   RESOLUTION: '512px' | '1K' | '2K' | '4K'  (higher = sharper but slower)
//   ASPECT_RATIO: '4:3' matches the kiosk screen; '16:9' matches the video
const RESOLUTION = '2K';
const ASPECT_RATIO = '4:3';
// the two-person machine asks for '3:4' (tall) so two portraits sit side by side,
// or '16:9' (wide) when the projectors are open
const ALLOWED_ASPECTS = ['4:3', '3:4', '16:9'];

// Wraps the style prompt so the model edits THIS person rather than
// inventing a stranger.
// GALLERY (Dec 2026): look 'future' (sent by the one-visitor gallery kiosk) makes the
// portrait a little younger, glowing and slightly futuristic, still clearly the same person.
const FUTURE_LOOK =
  'Beauty and age: make them look a few years younger and radiant, with smooth, clear, glowing skin, ' +
  'softened fine lines, bright rested eyes and healthy hair, like flattering professional beauty lighting and retouching. ' +
  'They must stay clearly recognizable as the same person: keep their facial structure, natural skin tone and ethnicity, never lighten their skin. ' +
  'Add a subtle near-future feel: sleek modern styling, soft luminous or iridescent accents in the clothing or the light, a clean futuristic atmosphere, nothing costume-like. ';

function buildPrompt(style, visitor, look) {
  const extra = look === 'future' ? FUTURE_LOOK : '';
  const keepIdentity =
    'Keep their face, facial features, skin tone and identity exactly as they are. ' +
    'Do not reshape the face or change their features. ' +
    'Any skin retouching or beauty filter should follow the style notes below. ';

  // WITH the visitor's words: the words decide who they become (setting,
  // outfit, styling, pose); the brain reading only sets light and color.
  if (visitor) {
    return (
      'Turn this photo into a hyperrealistic, high-resolution photograph of the same person as: "' + visitor + '". ' +
      'Fully commit to these words: choose the setting, outfit, hair, styling and pose that fit them, ' +
      'as a real photograph, not a costume or illustration. ' +
      keepIdentity + extra +
      'Light and color from their brain reading: ' + style + '. ' +
      (look === 'future'
        // GALLERY: catch them in the middle of the activity, holding its tools, so the film continues it
        ? 'Show them in the middle of doing what these words describe, holding the tools or objects that belong to it ' +
          '(for example a crochet artist holding a hook and yarn with a piece in progress), in the place where it happens. '
        : '') +
      'Frame from the waist up or wider so their body and pose are visible and ready to move, ' +
      'sharp focus on the face, true-to-life colors. No text, no watermark.'
    );
  }

  // WITHOUT words: the quiet nature portrait from the brain reading.
  return (
    'Turn this photo into a hyperrealistic, high-resolution natural portrait photograph of the same person outdoors in nature. ' +
    keepIdentity + extra +
    'Show their natural beauty with flattering soft natural light; no fantasy or special effects. ' +
    'Setting and light from their brain reading: ' + style + '. ' +
    'Head-and-shoulders framing, sharp focus on the eyes, true-to-life colors, like a professional outdoor portrait photograph. No text, no watermark.'
  );
}

const DEFAULT_STYLE =
  'in a quiet green garden, soft overcast daylight, relaxed natural expression';

export default async function handler(req, res) {
  // only visitors who entered the access code on the page get a valid pass
  if (!hasValidToken(req)) {
    return res.status(401).json({ error: 'locked: enter the access code first' });
  }

  // GET ?verse=words → only the wait-screen words (to try the writing without making a portrait)
  if (req.method === 'GET' && req.query && req.query.verse) {
    return res.status(200).json({ verse: await writeVerse(cleanVisitorWords(String(req.query.verse)), 9000, req.query.q).catch(e => ({ error: e.message })) });
  }
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Use POST' });
  }

  const { image, prompt, visitor, aspect, verse, question, look } = req.body;   // verse: true → also write the wait-screen words (gallery kiosk)
  const aspectRatio = ALLOWED_ASPECTS.includes(aspect) ? aspect : ASPECT_RATIO; // image: base64 selfie, prompt: style from the brain reading, visitor: their own words

  if (!image) {
    return res.status(400).json({ error: 'No image provided' });
  }

  if (!process.env.REPLICATE_API_TOKEN) {
    return res.status(500).json({
      error: 'REPLICATE_API_TOKEN is not set in this project\'s environment variables yet.'
    });
  }

  // THE STOP: no new visitor once the money left can't pay for a portrait and a film
  if (!(await canSpend('portrait'))) return res.status(402).json({ error: 'budget used up: the machine has spent all its coins', stopped: true });

  const style = (prompt && prompt.trim()) ? prompt.trim() : DEFAULT_STYLE;

  try {
    const replicate = new Replicate();

    const input = {
      prompt: buildPrompt(style, cleanVisitorWords(visitor), look),
      image_input: [image],
      resolution: RESOLUTION,
      aspect_ratio: aspectRatio,
      output_format: 'jpg'
    };

    // start the job and return right away — the page polls /api/prediction
    // the portrait and the words for the wait are made at the same time
    const words = verse ? cleanVisitorWords(visitor) : '';
    const [prediction, written] = await Promise.all([
      replicate.predictions.create({ model: MODEL, input }),
      words ? writeVerse(words, 9000, question).catch(() => null) : Promise.resolve(null),
    ]);
    await chargePortrait(prediction.id);        // NEW MEDIA COIN: charged as the portrait starts
    return res.status(200).json({ id: prediction.id, status: prediction.status, verse: written });

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}
