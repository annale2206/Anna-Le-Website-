// coin-counter.js: NEW MEDIA COIN, the corner countdown of the $300 Google
// Cloud credit (1 coin = 1 dollar). Used by identity-machine-gallery.html and
// collection.html. The count itself is kept on the server (api/_coin.js):
// every film Google finishes takes its cost off, and this corner rolls down to
// the new number and shows what that film cost.
//
//   mountCoin({ token: () => accessToken, corner: 'bottom-right' })
//   window.dispatchEvent(new Event('coin-check'))   → ask for the count now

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
    font-family:'VT323', monospace; font-size:clamp(34px, 3.6vw, 66px); line-height:1; color:#e8f0ee; }
  #nm-coin .num i{ font-style:normal; color:#ffd23f; font-size:.62em; }
  #nm-coin .sub{ font-size:clamp(9px, .7vw, 12px); letter-spacing:.14em; text-transform:uppercase; opacity:.8; }
  #nm-coin .hit{ font-family:'VT323', monospace; font-size:clamp(20px, 1.9vw, 34px); color:#ff6b6b; height:1.1em;
    opacity:0; transform:translateY(0); transition:opacity .4s ease, transform 2.4s ease; }
  #nm-coin .hit.show{ opacity:1; transform:translateY(${v === 'top' ? '.5em' : '-.5em'}); }
  #nm-coin.spending .num span{ color:#ffd23f; }`;
  document.head.appendChild(css);

  const el = document.createElement('div');
  el.id = 'nm-coin';
  el.innerHTML = `${v === 'bottom' ? '<div class="hit"></div>' : ''}<div class="lbl">new media coin</div>
    <div class="num"><i>◎</i><span>---.--</span></div><div class="sub">left of 300 · each film costs coins</div>
    ${v === 'top' ? '<div class="hit"></div>' : ''}`;
  document.body.appendChild(el);
  const num = el.querySelector('.num span'), hit = el.querySelector('.hit'), sub = el.querySelector('.sub');

  let shown = null, busy = false;
  const fmt = x => x.toFixed(2);

  function rollTo(target) {
    const from = shown, t0 = performance.now(), dur = 2600;
    el.classList.add('spending');
    hit.textContent = '−' + fmt(from - target) + ' · last film';
    hit.classList.remove('show'); void hit.offsetWidth; hit.classList.add('show');
    const step = now => {
      const k = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - k, 3);
      num.textContent = fmt(from + (target - from) * e);
      if (k < 1) requestAnimationFrame(step);
      else { el.classList.remove('spending'); setTimeout(() => hit.classList.remove('show'), 5000); }
    };
    requestAnimationFrame(step);
    shown = target;
  }

  async function check() {
    const t = token && token();
    if (!t || busy) return;
    busy = true;
    try {
      const r = await fetch('/api/archive?coin=1', { cache: 'no-store', headers: { 'x-im-token': t } });
      if (r.ok) {
        const c = (await r.json()).coin;
        if (c && Number.isFinite(c.left)) {
          sub.textContent = `left of 300 · one film ≈ ${fmt(c.filmCost)} coins`;
          if (shown === null) { shown = c.left; num.textContent = fmt(c.left); }
          else if (c.left < shown - 0.004) rollTo(c.left);
          else if (c.left > shown + 0.004) { shown = c.left; num.textContent = fmt(c.left); }
          el.classList.add('on');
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
