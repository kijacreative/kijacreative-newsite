/* The signal screen: a noisy waveform that tunes in to a clean one, with four chips that light as it clears.
   One markup, two scripts that animate it. `prefix` names the data attributes the script looks for:
     kb  the home page's Signal section, driven by src/widgets/home-b.js
     ks  the Signal Test and website-check pages, driven by src/widgets/signal-screen.js
   The markup already shows the finished, clear signal, so without JavaScript, or with reduced motion, nothing is
   mid-animation or hidden. The four chips stand for the four areas the brand test scores, in the order the quiz lists them
   (Positioning, Identity, Digital presence, System clarity), which is how the page's own copy names them: message, look,
   conversion, consistency. src/widgets/signal-screen.js lights them from a result's per-area scores. */
const GAPS = ['message', 'look', 'conversion', 'consistency'];

export const signalScreen = (prefix = 'kb') => `<figure class="kb-wave${prefix === 'ks' ? ' ks-wave' : ''}" aria-label="A noisy signal resolving into a clean one">
      <svg viewBox="0 0 600 220" preserveAspectRatio="none" aria-hidden="true"><path class="kb-wave__ghost" d="M0 110 Q 75 40 150 110 T 300 110 T 450 110 T 600 110"/><path class="kb-wave__line" data-${prefix}-wave d="M0 110 Q 75 40 150 110 T 300 110 T 450 110 T 600 110"/></svg>
      <figcaption>
        <span class="kb-wave__read">Signal: <b data-${prefix}-wave-read>clear</b></span>
        <span class="kb-gaps">${GAPS.map((g) => `<span class="kb-gap is-on" data-${prefix}-gap>${g}</span>`).join('')}</span>
      </figcaption>
    </figure>`;
