// api/_coin.js  (helper, not its own route: files starting with _ don't count
// toward Vercel's 12-function limit)
//
// NEW MEDIA COIN: the gallery's countdown of the Google Cloud credit.
// 1 coin = 1 US dollar of the $300 Google credit. Every film Google makes is
// charged once, by its length, the moment it is finished (films made on
// Replicate as a backup don't touch the Google credit, so they cost no coins).
//
// Google has no live "credit left" number a website can read, so the count is
// kept here, in Upstash Redis. Two optional Vercel environment variables:
//   COIN_START             what the counter started from (default 299.60:
//                          the $300 credit minus the 4-second test film)
//   COIN_PRICE_PER_SECOND  what Google charges per second of film
//                          (default 0.10: Veo 3.1 Fast, 720p, no sound)
// If the count ever drifts from Google's billing page, change COIN_START.

import { Redis } from '@upstash/redis';

const redis = (process.env.KV_REST_API_URL && process.env.KV_REST_API_TOKEN)
  ? new Redis({ url: process.env.KV_REST_API_URL, token: process.env.KV_REST_API_TOKEN })
  : null;

const SPENT = 'im:coin:spent-cents';
const START = () => Number(process.env.COIN_START || 299.60);
const PRICE = () => Number(process.env.COIN_PRICE_PER_SECOND || 0.10);

// when a film is started: remember how long it will be
export async function noteFilm(opId, seconds) {
  if (!redis) return;
  try { await redis.set('im:coin:sec:' + opId, Number(seconds) || 8, { ex: 60 * 60 * 24 * 3 }); } catch (e) {}
}

// when a film is finished: charge it once (polling twice never charges twice)
export async function chargeFilm(opId) {
  if (!redis) return null;
  try {
    const first = await redis.set('im:coin:paid:' + opId, 1, { nx: true, ex: 60 * 60 * 24 * 120 });
    if (!first) return null;
    const seconds = Number(await redis.get('im:coin:sec:' + opId)) || 8;
    const cents = Math.round(seconds * PRICE() * 100);
    await redis.incrby(SPENT, cents);
    return cents / 100;
  } catch (e) { return null; }
}

// { left, start, spent, price, films } for the counter on the screens
export async function coinState() {
  const start = START();
  let spentCents = 0;
  if (redis) { try { spentCents = Number(await redis.get(SPENT)) || 0; } catch (e) {} }
  const spent = spentCents / 100;
  return { left: Math.max(0, Math.round((start - spent) * 100) / 100), start, spent, price: PRICE(),
           filmCost: Math.round(8 * PRICE() * 100) / 100 };
}
