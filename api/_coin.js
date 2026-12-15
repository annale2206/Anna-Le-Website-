// api/_coin.js  (helper, not its own route: files starting with _ don't count
// toward Vercel's 12-function limit)
//
// NEW MEDIA COIN: the gallery's countdown of the money the machine spends.
// Real money is counted in dollars here; the screens show it times four
// (COIN_RATE 4: the $300 Google credit shows as 1200 coins, an 8-second film
// that costs $0.80 shows as 3.20 coins).
//
// Each job is charged once, the moment it starts:
//   portrait (Nano Banana 2 on Replicate)  COIN_IMAGE_PRICE      default $0.10
//   film (Veo 3.1 Fast, Google or Replicate) COIN_PRICE_PER_SECOND default $0.10 / second
// The screens then tick down cent by cent while the visitor waits.
//
// Google has no live "credit left" number a website can read, so the count is
// kept here, in Upstash Redis. Optional Vercel environment variables:
//   COIN_START   dollars the count started from (default 329.60: the $300 credit
//                plus the $30 prepayment, minus the 4-second test film)
// THE STOP: when what is left can't pay for one more visitor (portrait + film),
// api/generate-persona.js and api/generate-video.js refuse new work, so the
// project never spends more than COIN_START. The screens show 0 and stop.
//   COIN_RATE    coins per dollar on the screens (default 4)
// If the count drifts from Google's billing page, change COIN_START.

import { Redis } from '@upstash/redis';

const redis = (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN)
  ? new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN })
  : null;

const SPENT = 'im:coin:spent-cents';      // real money spent, in US cents
const LAST = 'im:coin:last';
const num = (v, d) => (Number.isFinite(Number(v)) && v !== undefined && v !== '' ? Number(v) : d);
const START = () => num(process.env.COIN_START, 329.60);
const TOTAL = 330;                       // shown as the full amount on the screens (dollars)
const RATE = () => num(process.env.COIN_RATE, 4);
const SECOND = () => num(process.env.COIN_PRICE_PER_SECOND, 0.10);
const IMAGE = () => num(process.env.COIN_IMAGE_PRICE, 0.10);
const VISIT = () => IMAGE() + 8 * SECOND();     // one visitor: a portrait and an 8-second film

// is there money left for this job? (portrait: a whole visit must still fit; film: just the film)
export async function canSpend(kind, seconds = 8) {
  if (!redis) return true;                       // no count kept: never block
  let spentCents = 0;
  try { spentCents = Number(await redis.get(SPENT)) || 0; } catch (e) { return true; }
  const left = START() - spentCents / 100;
  const need = kind === 'portrait' ? VISIT() : (Number(seconds) || 8) * SECOND();
  return left >= need - 1e-9;
}

// charge one job once (a retried call with the same key is never charged twice)
async function charge(key, dollars, kind) {
  if (!redis || !key) return null;
  try {
    const first = await redis.set('im:coin:job:' + key, 1, { nx: true, ex: 60 * 60 * 24 * 120 });
    if (!first) return null;
    const cents = Math.round(dollars * 100);
    await redis.incrby(SPENT, cents);
    await redis.set(LAST, JSON.stringify({ kind, coins: cents / 100 * RATE(), t: Date.now() }));
    return cents / 100;
  } catch (e) { return null; }
}
export const chargePortrait = id => charge('img:' + id, IMAGE(), 'portrait');
export const chargeFilm = (id, seconds) => charge('vid:' + id, (Number(seconds) || 8) * SECOND(), 'film');
// the artist's own studio films: full Veo 3.1, COIN_STUDIO_PRICE per second (default $0.20)
export const chargeStudio = (id, seconds) => charge('studio:' + id, (Number(seconds) || 8) * num(process.env.COIN_STUDIO_PRICE, 0.20), 'studio film');
export async function canSpendDollars(d) {
  if (!redis) return true;
  let spentCents = 0; try { spentCents = Number(await redis.get(SPENT)) || 0; } catch (e) { return true; }
  return START() - spentCents / 100 >= d - 1e-9;
}

// { left, start, rate, filmCost, imageCost, last } in coins, for the counter on the screens
export async function coinState() {
  const rate = RATE();
  let spentCents = 0, last = null;
  if (redis) {
    try { spentCents = Number(await redis.get(SPENT)) || 0; } catch (e) {}
    try { const l = await redis.get(LAST); last = typeof l === 'string' ? JSON.parse(l) : l; } catch (e) {}
  }
  const r2 = x => Math.round(x * 100) / 100;
  return {
    left: Math.max(0, r2((START() - spentCents / 100) * rate)),
    start: r2(TOTAL * rate),
    stopped: (START() - spentCents / 100) < VISIT() - 1e-9,
    rate,
    filmCost: r2(8 * SECOND() * rate),
    imageCost: r2(IMAGE() * rate),
    last,
  };
}
