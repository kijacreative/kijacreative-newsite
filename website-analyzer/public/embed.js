/*
 * Kija Signal Test: embed loader.
 *
 * Put an empty element with id "kija-analyzer" on the page, then load this file with defer:
 *   <script src="https://analyze.example.com/embed.js" defer data-target="kija-analyzer"></script>
 *
 * It adds one lazy-loaded iframe and resizes it to fit. It reads nothing from the host page, sets no
 * cookies, and only listens for height messages from its own frame. The first valid height message (at least 120 px,
 * which the real form always is) also marks the mount with data-kgi-ready, so a page that shows a plain link until the
 * form is really there knows when to hide it. If the visitor had keyboard focus on something inside the mount at that
 * moment (the link), focus moves to the frame instead of falling back to the top of the page.
 */
(function () {
  var script = document.currentScript;
  if (!script || !script.src) return;
  var origin = new URL(script.src).origin;
  var mount = document.getElementById(script.getAttribute("data-target") || "kija-analyzer");
  if (!mount || mount.querySelector("iframe")) return;

  // At the default text size the form is 161 to 184 px tall on a wide layout (the fine print can wrap) and 253 to 277 px
  // when its field and button stack, which happens at a width of about 500 px or less (up to about 516 px with a wider
  // fallback font). The starting height is a little above those, so it does not undershoot. Larger text sizes make the
  // form taller than this; the page below then moves down once, and the frame is never clipped (see the cap below).
  var narrow = (mount.clientWidth || window.innerWidth) < 520;
  var initial = parseInt(script.getAttribute("data-initial-height") || (narrow ? "285" : "190"), 10);
  var frame = document.createElement("iframe");
  frame.src = origin + "/embed";
  frame.title = "Analyze your website";
  frame.loading = "lazy";
  frame.setAttribute("scrolling", "no");
  frame.style.cssText = "display:block;width:100%;border:0;height:" + (isNaN(initial) ? 190 : initial) + "px";

  window.addEventListener("message", function (event) {
    // Only our own frame, from our own origin, and only a plain number.
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || data.type !== "kgi:height" || typeof data.height !== "number" || !isFinite(data.height) || data.height < 120) return;
    frame.style.height = Math.min(Math.ceil(data.height), 900) + "px";
    var hadFocus = mount.contains(document.activeElement) && document.activeElement !== frame;
    mount.setAttribute("data-kgi-ready", "");
    if (hadFocus) frame.focus();
  });

  mount.appendChild(frame);
})();
