/* ==========================================================================
   SIGNAL SCREEN — the Signal Test page and the website-check page.
   Animates the figure from src/templates/signal-screen.js (data-ks-* attributes): a noisy waveform that tunes in to a
   clean one, with four chips that light as it clears.

   On the Signal Test page the screen is sticky beside the website check and the brand test, so it rides down the page
   with both, and its signal clears as the visitor moves through the section marked data-ks-track. Where the layout
   is a single column the screen is not pinned, so it tunes in as it scrolls up into view instead. It also tunes in as the
   pointer moves across it.

   When the visitor finishes the brand test, the quiz announces the result (a "kija:signal-result" event from
   src/widgets/brand-signal-test.js: the score, the band and each area's percentage) and the screen settles on it: the
   band's word, a wave as clear as the score, and each chip lit only if the quiz's bar for that area is not flagged. So the
   screen never says "clear" beside a card that says "weak", and never shows an area as sound that the card lists as weak.
   That holds with reduced motion and without IntersectionObserver too: there the screen shows the result in one still
   frame instead of animating towards it.

   Motion is spent only while something is happening: the screen moves for a few seconds after the page last scrolled, the
   pointer moved over it, or its state changed, then stops where it is, and it does not run at all while off screen.
   With reduced motion (or no IntersectionObserver) nothing moves; before any result the markup's finished, clear signal
   stays, as it does without JavaScript. Self-contained: no dependency on the home page's script or on the Motion library.
   ========================================================================== */
(function () {
  'use strict';
  var path = document.querySelector('[data-ks-wave]');
  if (!path) return;
  var fig = path.closest ? path.closest('.kb-wave') : null;
  if (!fig) return;
  var still = (window.matchMedia && matchMedia('(prefers-reduced-motion: reduce)').matches) || !('IntersectionObserver' in window);

  var read = fig.querySelector('[data-ks-wave-read]');
  var gaps = Array.prototype.slice.call(fig.querySelectorAll('[data-ks-gap]'));
  var cell = (fig.closest && fig.closest('.ks-split__screen')) || fig;
  var track = document.querySelector('[data-ks-track]') || fig;
  // Before any result: how clear the signal is as the visitor scrolls. 'weak' is left out on purpose, it is a band word.
  var labels = ['faint', 'fuzzy', 'getting there', 'clear'];
  // The quiz's bands (src/widgets/brand-signal-test.js band()) in the screen's words, and how many chips each lights if
  // a result arrives without per-area scores.
  var BANDS = { 'strong signal': ['strong', 4], 'mixed signal': ['mixed', 3], 'weak signal': ['weak', 2], 'no signal': ['none', 0] };
  // Which chip each of the quiz's areas lights (chip order: message, look, conversion, consistency), and the percentage from
  // which the quiz draws an area's bar unflagged (brand-signal-test.js: flagged weak under 40, mid under 70).
  var AREAS = { positioning: 0, identity: 1, digital: 2, system: 3 }, SOUND = 70;
  var clamp = function (a, b, v) { return Math.max(a, Math.min(b, v)); };
  var noise = function (x, k) { return Math.sin(x * 0.11 + k) * 0.5 + Math.sin(x * 0.37 - k * 1.7) * 0.3 + Math.sin(x * 0.91 + k * 2.3) * 0.2; };

  var result = null;   // set when the quiz reports a result: { clarity, word, on: [four booleans] }
  var clarity = 0, hover = null, t = 0, raf = 0, visible = false, awakeUntil = 0, shownWord = '', shownOn = '';

  // The event's detail, or null if it is not a usable result.
  function parse(e) {
    var d = e && e.detail;
    if (!d || typeof d.score !== 'number' || !isFinite(d.score)) return null;
    var score = clamp(0, 100, d.score) / 100;
    var band = BANDS[String(d.band || '').toLowerCase()] || null;
    var on = null;
    if (d.pillars && d.pillars.length) {
      on = [false, false, false, false];
      Array.prototype.forEach.call(d.pillars, function (p) {
        if (p && AREAS.hasOwnProperty(p.key) && typeof p.pct === 'number') on[AREAS[p.key]] = p.pct >= SOUND;
      });
    } else {
      var n = band ? band[1] : Math.round(score * 4);
      on = [0, 1, 2, 3].map(function (i) { return i < n; });
    }
    return { clarity: score, word: band ? band[0] : 'measured', on: on };
  }

  // Pinned beside the tests: 0 while the section's top is still below three quarters of the way down the window, 1 once its
  // bottom has risen to 60% of the way down, so the signal is clear by the time the visitor has been through everything in
  // it. Not pinned (a single column): 0 as the screen enters at the bottom of the window, 1 once it has scrolled up to
  // the middle, so it tunes in as it is read.
  function progress() {
    var vh = window.innerHeight || 800;
    if (window.getComputedStyle(cell).position === 'sticky') {
      var r = track.getBoundingClientRect();
      return clamp(0, 1, (vh * 0.75 - r.top) / (r.height + vh * 0.15));
    }
    return clamp(0, 1, (vh * 0.92 - fig.getBoundingClientRect().top) / (vh * 0.5));
  }

  // Writes the wave, the word and the chips for the current clarity. `jitter` adds the per-frame shimmer of the animated wave.
  function render(jitter) {
    var d = '', n = 120;
    for (var i = 0; i <= n; i++) {
      var x = i / n * 600;
      var clean = Math.sin(x / 600 * Math.PI * 4) * 70;
      var junk = noise(x, t) * 85 * (1 - clarity) + (jitter ? (Math.random() - 0.5) * 26 * (1 - clarity) : 0);
      d += (i ? ' L' : 'M') + x.toFixed(1) + ' ' + (110 - clean * (0.35 + 0.65 * clarity) - junk).toFixed(1);
    }
    path.setAttribute('d', d);
    var lit = Math.round(clarity * 4.2 - 0.4);
    var on = result ? result.on : [0, 1, 2, 3].map(function (i) { return i < lit; });
    var word = result ? result.word : labels[clamp(0, 3, Math.floor(clarity * 3.999))];
    var key = on.join();
    if (key !== shownOn) { shownOn = key; gaps.forEach(function (g, i) { g.classList.toggle('is-on', Boolean(on[i])); }); }
    if (word !== shownWord) { shownWord = word; if (read) read.textContent = word; }
  }

  if (still) {
    // Nothing moves. A result still has to show, so the screen is redrawn once, still, at the result's clarity.
    window.addEventListener('kija:signal-result', function (e) {
      var r = parse(e);
      if (!r) return;
      result = r; clarity = r.clarity; t = 3; render(false);
    });
    return;
  }

  function draw(now) {
    raf = 0; t += 0.045;
    var target = result ? result.clarity : (hover !== null ? Math.max(progress(), hover) : progress());
    clarity += (target - clarity) * 0.08;
    render(true);
    // Keep moving while the signal is still settling or the page has just been active; otherwise stop where it is.
    if (visible && (Math.abs(target - clarity) > 0.002 || now < awakeUntil)) raf = requestAnimationFrame(draw);
  }

  // Anything that could change what the screen should show starts it moving for a few seconds.
  function wake() {
    awakeUntil = (window.performance && performance.now ? performance.now() : 0) + 4000;
    if (visible && !raf) raf = requestAnimationFrame(draw);
  }

  new IntersectionObserver(function (en) {
    visible = en[en.length - 1].isIntersecting;   // the newest entry: the callback can be handed several at once
    if (visible) wake();
  }).observe(fig);
  window.addEventListener('scroll', wake, { passive: true });
  window.addEventListener('resize', wake);

  window.addEventListener('kija:signal-result', function (e) {
    var r = parse(e);
    if (!r) return;
    result = r;
    wake();
  });

  if (window.matchMedia && matchMedia('(hover: hover) and (pointer: fine)').matches) {
    fig.addEventListener('pointermove', function (e) { var r = fig.getBoundingClientRect(); hover = clamp(0, 1, (e.clientX - r.left) / r.width); wake(); });
    fig.addEventListener('pointerleave', function () { hover = null; wake(); });
  }
})();
