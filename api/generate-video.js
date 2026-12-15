// api/generate-video.js
//
// Screen 3 of the identity machine: takes the studio portrait from screen 2
// and animates it into a short video, using Kling v3 Omni Video on
// Replicate — via Replicate's official Node.js client library.
//
// ─────────────────────────────────────────────────────────────────────────
// SETUP:
//
// 1. Same REPLICATE_API_TOKEN as generate-persona.js, already set in
//    Vercel's Environment Variables. The Replicate client below picks it
//    up automatically from that environment variable — no need to paste
//    it anywhere in this file.
//
// 2. package.json (in the project root) already lists "replicate" as a
//    dependency, so Vercel installs it automatically on deploy.
//
// 3. Confirmed input field for the starting image: `start_image` (a URI).
//    Constraints from the model's schema, worth knowing:
//      - format: .jpg / .jpeg / .png
//      - max size: 10MB
//      - minimum dimension: 300px
//      - aspect ratio: between 1:2.5 and 2.5:1
//    The `image` value coming from generate-persona.js will already be a
//    real hosted URL (Replicate returns one after generating the studio
//    portrait), so it satisfies the "uri" requirement automatically —
//    nothing extra to convert here.
//
// 4. Confirmed from a real 422 error: this model also requires a
//    `prompt` field alongside `start_image` — it's not optional. The
//    prompt below describes subtle, natural motion (breathing, slight
//    head turn, blinking) rather than anything dramatic, to keep the
//    animation feeling like a living portrait rather than a music video.
//    Adjust the wording if you want more or less movement in the result.
// ─────────────────────────────────────────────────────────────────────────

import Replicate from 'replicate';
import { hasValidToken } from './_auth.js';
import { cleanVisitorWords } from './_words.js';
import { useGoogle, startFilm } from './_vertex.js';
import { chargeFilm, canSpend, chargeStudio, canSpendDollars, chargePortrait } from './_coin.js';
import { accessCode, soloCode, sameCode } from './_auth.js';

// ASYNC UPDATE (Oct 2026): this route no longer waits for the video (Vercel
// was timing out). It starts the job and returns { id } right away; the page
// polls /api/prediction?id=... until the video is ready.

// Video generation (Kling) commonly takes even longer than image
// generation. With Fluid Compute enabled in Vercel's project settings,
// the platform allows up to 300 seconds — this uses 280 to leave a small
// safety margin under that ceiling.
export const config = {
  maxDuration: 30, // only starts the job now
};

// MODEL SWITCH (Oct 2026): Kling → Google Veo 3.1 Fast on Replicate.
// Same REPLICATE_API_TOKEN, no new key needed. To go back to Kling, set
// MODEL back to 'kwaivgi/kling-v3-omni-video' and use `start_image` instead
// of `image` in the input below (Kling also used duration 5).
const MODEL = 'google/veo-3.1-fast';

// GALLERY (Dec 2026): the page can ask for the cheaper Veo 3.1 Lite by sending
// tier: 'lite'. identity-machine-gallery.html does; identity-machine.html sends
// nothing and stays on Fast. Lite on Replicate: $0.05/s at 720p (about half of
// Fast). Lite always makes sound (the pages play films muted anyway) and only
// takes the inputs its Replicate page documents: prompt, image, duration,
// resolution, aspect_ratio. So no negative_prompt / generate_audio for Lite.
const LITE_MODEL = 'google/veo-3.1-lite';

// Veo options: duration 4, 6 or 8 seconds · resolution '720p' or '1080p'
// aspect_ratio '16:9' or '9:16'. Veo can also make matching sound — the
// kiosk page plays videos muted, so it's off here; set to true to try it.
const DURATION = 8;                 // default; the page asks for 8 s per scene
const ALLOWED_DURATIONS = [4, 6, 8];
const RESOLUTION = '720p';
const GENERATE_AUDIO = false;

// studio clean-up: image 1 = last frame of a clip, image 2 = the original starting image
const CLEAN_PROMPT =
  'Image 1 is a still frame taken from an AI video. Image 2 is the original high-quality photo it came from. ' +
  'Restore image 1 to the clean, natural, photographic quality of image 2: remove over-sharpening, halos, ' +
  'crunchy edges, compression blocks, smearing, noise, plastic or waxy skin and boosted contrast. Bring back ' +
  'fine natural detail (skin, hair, yarn and crochet texture, printed photos, small text) the way it looks in image 2, ' +
  'with the same soft studio light, colours and white balance as image 2. ' +
  'Do NOT change anything else: keep the exact pose, body position, framing, crop, camera angle, ' +
  'every object exactly where it is in image 1 and what is on it. Only the image quality changes.';

export default async function handler(req, res) {
  // only visitors who entered the access code on the page get a valid pass
  if (!hasValidToken(req)) {
    return res.status(401).json({ error: 'locked: enter the access code first' });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Use POST' });
  }

  // STUDIO (Dec 2026): the artist's own films, from studio.html. Full Veo 3.1 at 1080p,
  // her own prompt, no visitor wrapping. Needs both access codes, like the wall restart.
  if (req.body && req.body.studio) {
    const b = req.body;
    if (!sameCode(String(b.code || ''), soloCode() + accessCode())) return res.status(403).json({ error: 'wrong code' });

    // CLEAN (Dec 2026): before the next clip starts from the last frame of the one before,
    // an image AI repairs that frame against the original starting image, so the quality
    // doesn't drop clip after clip. Same pose and framing, only the image quality changes.
    // The page polls /api/prediction?id=... like a portrait; output = the cleaned frame URL.
    if (b.clean) {
      if (!process.env.REPLICATE_API_TOKEN) return res.status(500).json({ error: 'REPLICATE_API_TOKEN is not set' });
      if (!b.frame || !b.reference) return res.status(400).json({ error: 'frame and reference needed' });
      if (!(await canSpendDollars(0.15))) return res.status(402).json({ error: 'budget used up', stopped: true });
      try {
        const replicate = new Replicate();
        const prediction = await replicate.predictions.create({ model: 'google/nano-banana-2', input: {
          prompt: CLEAN_PROMPT,
          image_input: [b.frame, b.reference],
          resolution: '2K',
          aspect_ratio: b.aspect === '16:9' ? '16:9' : '9:16',
          output_format: 'jpg'
        } });
        await chargePortrait(prediction.id);
        return res.status(200).json({ id: prediction.id, status: prediction.status });
      } catch (err) { return res.status(500).json({ error: err.message }); }
    }

    if (!useGoogle()) return res.status(500).json({ error: 'Google is not set up' });
    const secs = [4, 6, 8].includes(Number(b.duration)) ? Number(b.duration) : 8;
    if (!(await canSpendDollars(secs * 0.20))) return res.status(402).json({ error: 'budget used up', stopped: true });
    if (!b.image || !b.prompt) return res.status(400).json({ error: 'image and prompt needed' });
    try {
      const id = await startFilm({ image: b.image, prompt: String(b.prompt).slice(0, 2000), seconds: secs,
        aspectRatio: b.aspect === '16:9' ? '16:9' : '9:16', negativePrompt: String(b.negative || '').slice(0, 600),
        model: b.fast ? 'veo-3.1-fast-generate-001' : 'veo-3.1-generate-001', resolution: '1080p' });
      await chargeStudio(id, secs);
      return res.status(200).json({ id, status: 'starting', provider: 'google' });
    } catch (err) { return res.status(500).json({ error: err.message }); }
  }

  // image: portrait URL · prompt: motion from the brain reading (one scene)
  // visitor: the visitor's own words · duration: 4, 6 or 8 seconds
  // part: 0 for the first part of the film; later parts start from the last
  // frame of the part before (sent as a JPEG data URL), so the film continues.
  // aspect: '16:9' (wide) or '9:16' (tall, used by the two-person machine)
  const { image, prompt, visitor, duration, part, aspect, tier, act } = req.body;   // act: 'fit' from the gallery kiosk
  const lite = tier === 'lite';
  const aspectRatio = ['16:9', '9:16'].includes(aspect) ? aspect : '16:9';
  const partNum = Math.max(0, Math.min(9, Number(part) || 0));
  const seconds = ALLOWED_DURATIONS.includes(Number(duration)) ? Number(duration) : DURATION;
  const words = cleanVisitorWords(visitor);

  const DEFAULT_MOTION_PROMPT = 'subtle natural motion, gentle breathing, ' +
    'slight head turn, soft blinking, cinematic portrait animation, minimal camera movement';

  const eegPart = (prompt && String(prompt).trim()) ? String(prompt).trim().slice(0, 900) : DEFAULT_MOTION_PROMPT;
  let finalPrompt;
  if (words) {
    // the visitor's words lead: they say what the person DOES;
    // the brain reading sets the energy, light and camera
    finalPrompt = act === 'fit'
      // GALLERY (Dec 2026): the movement comes from the words themselves, not a stock dance
      ? 'The person in this image is ' + words + '. Show them doing exactly what these words describe, ' +
        'with the actions, objects and place that belong to it (a painter paints at an easel, a doctor cares for a patient, ' +
        'a gardener tends plants, a pilot flies). Purposeful, natural movement that fits that activity, clearly visible, ' +
        'not just small facial motion. Do not dance unless the words are about dancing. ' +
        'Mood, light and camera from their brain reading: ' + eegPart
      : 'The person in this image is ' + words + '. Show them clearly acting this out with visible, ' +
        'expressive movement of the whole body (for example dancing, performing, walking, gesturing), ' +
        'not just small facial motion. Energy and light from their brain reading: ' + eegPart;
  } else {
    finalPrompt = eegPart;
  }
  if (partNum > 0) finalPrompt += '. This continues an earlier shot: start exactly from this frame and keep the same place, light and camera direction';
  finalPrompt += '. Keep the same person, face and identity throughout, realistic motion.';

  if (!image || typeof image !== 'string' ||
      !(/^https:\/\//.test(image) || /^data:image\/(jpeg|png);base64,/.test(image)) ||
      image.length > 4000000) {
    return res.status(400).json({ error: 'No usable image provided' });
  }

  // THE STOP: no new film once the money left can't pay for it
  if (!(await canSpend('film', seconds))) return res.status(402).json({ error: 'budget used up: the machine has spent all its coins', stopped: true });

  // GOOGLE (Dec 2026): when GOOGLE_SERVICE_ACCOUNT_JSON is set, films are made
  // with Veo on Google Cloud (Vertex AI) and paid from the Google Cloud credit.
  // If Google refuses for any reason, the film is made on Replicate as before.
  if (useGoogle()) {
    try {
      const id = await startFilm({ image, prompt: finalPrompt, seconds, aspectRatio,
        negativePrompt: 'distorted face, warped features, extra limbs, text, watermark' });
      await chargeFilm(id, seconds);        // NEW MEDIA COIN: charged as the film starts
      return res.status(200).json({ id, status: 'starting', provider: 'google' });
    } catch (err) {
      console.warn('[generate-video] Google Veo refused, using Replicate instead:', err.message);
    }
  }

  if (!process.env.REPLICATE_API_TOKEN) {
    return res.status(500).json({
      error: 'REPLICATE_API_TOKEN is not set in this project\'s environment variables yet.'
    });
  }

  try {
    const replicate = new Replicate();

    const input = lite ? {
      image: image,                 // the portrait from stage 02 = first frame
      prompt: finalPrompt,
      duration: seconds,
      resolution: RESOLUTION,
      aspect_ratio: aspectRatio
    } : {
      image: image,                 // the portrait from stage 02 = first frame
      prompt: finalPrompt,
      duration: seconds,
      resolution: RESOLUTION,
      aspect_ratio: aspectRatio,
      generate_audio: GENERATE_AUDIO,
      negative_prompt: 'distorted face, warped features, extra limbs, text, watermark'
    };

    // start the job and return right away — the page polls /api/prediction
    let prediction;
    try {
      prediction = await replicate.predictions.create({ model: lite ? LITE_MODEL : MODEL, input });
    } catch (err) {
      // Dec 2026: Replicate disabled Veo 3.1 Lite ("Version disabled"). If Lite is
      // refused for any reason, make the film with Veo 3.1 Fast instead.
      if (!lite) throw err;
      console.warn('[generate-video] Lite refused, using Fast instead:', err.message);
      prediction = await replicate.predictions.create({ model: MODEL, input: {
        ...input, generate_audio: GENERATE_AUDIO,
        negative_prompt: 'distorted face, warped features, extra limbs, text, watermark' } });
    }
    await chargeFilm(prediction.id, seconds);   // NEW MEDIA COIN: a Replicate film costs the same per second
    return res.status(200).json({ id: prediction.id, status: prediction.status });

  } catch (err) {
    return res.status(500).json({ error: err.message });
  }
}