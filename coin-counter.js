// coin-counter.js: NEW MEDIA COIN, the corner countdown of the money the
// machine spends (shown times four: the $300 Google credit = 1200 coins). Used by
// identity-machine-gallery.html and collection.html. The count is kept on the
// server (api/_coin.js): each portrait and film is charged as it starts, and
// this corner ticks down to the new number one cent at a time, like a clock,
// while the visitor waits.
//
//   mountCoin({ token: () => accessToken, corner: 'bottom-right' })
//   window.dispatchEvent(new Event('coin-check'))   → ask for the count now

const TICK_MS = 250;          // one cent every 0.25 s: a film (3.20) ticks for about 80 s, about as long as Veo takes

export function mountCoin({ token, corner = 'bottom-right', every = 15000 } = {}) {
  const [v, h] = corner.split('-');
  const css = document.createElement('style');
  css.textContent = `
  #nm-coin{ position:fixed; ${v}:3vh; ${h}:3vw; z-index:40; pointer-events:none; text-align:${h};
    font-family:'Space Mono', monospace; color:#9fb0b5; text-shadow:0 1px 8px rgba(0,0,0,.9);
    opacity:0; transition:opacity .8s ease; }
  #nm-coin.on{ opacity:1; }
  #nm-coin .lbl{ font-size:clamp(10px, .8vw, 14px); letter-spacing:.22em; text-transform:uppercase; }
  #nm-coin .num{ display:flex; align-items:baseline; gap:.35em; justify-content:${h === 'right' ? 'flex-end' : 'flex-start'};
    font-family:'VT323', monospace; font-size:clamp(34px, 3.6vw, 66px); line-height:1; color:#e8f0ee;
    font-variant-numeric:tabular-nums; }
  #nm-coin .num i{ font-style:normal; color:#ffd23f; font-size:.62em; display:inline-block; }
  #nm-coin .num span{ transition:color .6s ease; }
  #nm-coin.spending .num span{ color:#ffd23f; }
  #nm-coin.spending .num i{ animation:nmspin 1.6s linear infinite; }
  @keyframes nmspin{ to{ transform:rotateY(360deg); } }
  #nm-coin .sub{ font-size:clamp(9px, .7vw, 12px); letter-spacing:.14em; text-transform:uppercase; opacity:.8; }
  #nm-coin .hit{ font-family:'VT323', monospace; font-size:clamp(18px, 1.7vw, 30px); color:#ff6b6b; height:1.15em;
    opacity:0; transition:opacity .6s ease; }
  #nm-coin.spending .hit{ opacity:1; }
  #nm-coin.empty .num span{ color:#ff6b6b; }
  /* square or tall screens (the show screen's middle square): sit above the kiosk's bottom captions */
  @media (max-aspect-ratio: 4/3){ #nm-coin{ ${v}:${v === 'bottom' ? '9vh' : '3vh'}; } }`;
  document.head.appendChild(css);

  const el = document.createElement('div');
  el.id = 'nm-coin';
  const hitHtml = '<div class="hit"></div>';
  el.innerHTML = `${v === 'bottom' ? hitHtml : ''}<div class="lbl">new media coin</div>
    <div class="num"><i>◎</i><span>---.--</span></div><div class="sub"></div>
    ${v === 'top' ? hitHtml : ''}`;
  document.body.appendChild(el);
  const num = el.querySelector('.num span'), hit = el.querySelector('.hit'), sub = el.querySelector('.sub');

  let shown = null, target = null, busy = false, spendLabel = '';
  const fmt = cents => (cents / 100).toFixed(2);

  // the clock: one cent at a time toward the server's number
  setInterval(() => {
    if (shown === null || target === null) return;
    if (shown > target) {
      const behind = shown - target;
      shown -= behind > 600 ? Math.ceil(behind / 150) : 1;   // far behind (many visitors at once): catch up faster
      if (shown < target) shown = target;
      num.textContent = fmt(shown);
      el.classList.add('spending');
      hit.textContent = '−' + fmt(behind) + (spendLabel ? ' · ' + spendLabel : '');
    } else if (el.classList.contains('spending')) {
      el.classList.remove('spending');
    }
  }, TICK_MS);

  async function check() {
    const t = token && token();
    if (!t || busy) return;
    busy = true;
    try {
      const r = await fetch('/api/archive?coin=1', { cache: 'no-store', headers: { 'x-im-token': t } });
      if (r.ok) {
        const c = (await r.json()).coin;
        if (c && Number.isFinite(c.left)) {
          const cents = Math.round(c.left * 100);
          sub.textContent = `of ${Math.round(c.start)} · portrait ${c.imageCost.toFixed(2)} · film ${c.filmCost.toFixed(2)}`;
          if (c.last && c.last.kind) spendLabel = c.last.kind === 'film' ? 'making a film' : 'making a portrait';
          if (shown === null || cents > shown) { shown = cents; num.textContent = fmt(cents); }
          target = cents;
          el.classList.add('on');
          // THE STOP: the money is spent, the machine makes nothing more
          if (c.stopped && !el.classList.contains('empty')) {
            el.classList.add('empty');
            sub.textContent = 'all coins spent · the machine has stopped';
            window.dispatchEvent(new Event('coin-empty'));
          }
        }
      }
    } catch (e) { /* the corner is optional */ }
    busy = false;
  }

  window.addEventListener('coin-check', () => setTimeout(check, 300));
  setInterval(check, every);
  // until the access code is in and the first count has arrived, look every 2 s
  const first = setInterval(() => { if (shown !== null) clearInterval(first); else check(); }, 2000);
  check();
  return { check };
}
