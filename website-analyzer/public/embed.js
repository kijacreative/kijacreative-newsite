/*
 * KIJA Growth Intelligence: embed loader.
 *
 * Put an empty element with id "kija-analyzer" on the page, then load this file with defer:
 *   <script src="https://analyze.example.com/embed.js" defer data-target="kija-analyzer"></script>
 *
 * It adds one lazy-loaded iframe and resizes it to fit. It reads nothing from the host page, sets no
 * cookies, and only listens for height messages from its own frame.
 */
(function () {
  var script = document.currentScript;
  if (!script || !script.src) return;
  var origin = new URL(script.src).origin;
  var mount = document.getElementById(script.getAttribute("data-target") || "kija-analyzer");
  if (!mount || mount.querySelector("iframe")) return;

  // The form is about 165 px tall on a wide layout and about 255 px when its field and button stack.
  var narrow = (mount.clientWidth || window.innerWidth) < 540;
  var initial = parseInt(script.getAttribute("data-initial-height") || (narrow ? "260" : "170"), 10);
  var frame = document.createElement("iframe");
  frame.src = origin + "/embed";
  frame.title = "Analyze your website";
  frame.loading = "lazy";
  frame.setAttribute("scrolling", "no");
  frame.style.cssText = "display:block;width:100%;border:0;height:" + (isNaN(initial) ? 170 : initial) + "px";

  window.addEventListener("message", function (event) {
    // Only our own frame, from our own origin, and only a plain number.
    if (event.origin !== origin || event.source !== frame.contentWindow) return;
    var data = event.data;
    if (!data || data.type !== "kgi:height" || typeof data.height !== "number" || !isFinite(data.height)) return;
    frame.style.height = Math.min(Math.max(Math.ceil(data.height), 120), 600) + "px";
  });

  mount.appendChild(frame);
})();
