// The live build: while the model writes a module, the window shows the
// module itself taking shape, piece by piece, instead of a wall of code.
//
// The reply streams as a ```json manifest block, then a ```html block written
// style first, markup second, script last (server/modules/prompt.js asks for
// that order). The preview sandbox renders only the style and the markup that
// has fully arrived: the script never runs here, so a half-written module
// can't do anything. The finished module then runs in the normal sandbox
// (ModuleFrame), which runs its script.

import { BASE_KIT, moduleCsp, tokenCss } from './moduleDocument.js';

export { partialModuleReply } from './moduleFormat.js';

/**
 * Split a partial module body into the CSS that has fully arrived and the
 * markup that can be shown. Scripts, a style still being written and a tag
 * cut off half way are left out. This function is also copied into the
 * preview sandbox as text (see LIVE_RENDERER), so it must stay
 * self-contained: no outside names, plain ES5.
 */
export function splitPartialModule(html) {
  var text = String(html || '');
  var css = '';
  var styleRe = /<style[^>]*>([\s\S]*?)<\/style>/gi;
  var m;
  while ((m = styleRe.exec(text))) css += m[1] + '\n';
  var body = text.replace(styleRe, '');
  var cut = body.search(/<style/i);
  if (cut >= 0) body = body.slice(0, cut);
  // A script ends what can be shown; markup written after it still shows.
  body = body.replace(/<script[^>]*>[\s\S]*?<\/script>/gi, '');
  cut = body.search(/<script/i);
  if (cut >= 0) body = body.slice(0, cut);
  var lt = body.lastIndexOf('<');
  if (lt > body.lastIndexOf('>')) body = body.slice(0, lt);
  return { css: css, body: body };
}

// Runs inside the preview sandbox. It keeps the DOM it already built, adds
// only what is new, lets each new piece land with a short lift and an accent
// glow, and keeps the newest piece in view.
const LIVE_RENDERER = `(function () {
  var split = (${splitPartialModule.toString()});
  var root = document.getElementById('hb-live-root');
  var modStyle = document.getElementById('hb-live-style');
  var tpl = document.createElement('template');
  var calm = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  function syncAttrs(a, b) {
    var i;
    for (i = a.attributes.length - 1; i >= 0; i--) {
      var n = a.attributes[i].name;
      if (n !== 'class' && !b.hasAttribute(n)) a.removeAttribute(n);
    }
    for (i = 0; i < b.attributes.length; i++) {
      var at = b.attributes[i];
      if (at.name === 'class') {
        var keep = (a.getAttribute('class') || '').split(/\\s+/).filter(function (c) { return c.indexOf('hb-live-') === 0; });
        var v = (at.value + ' ' + keep.join(' ')).trim();
        if (a.getAttribute('class') !== v) a.setAttribute('class', v);
      } else if (a.getAttribute(at.name) !== at.value) a.setAttribute(at.name, at.value);
    }
  }
  function sync(cur, next, fresh) {
    var a = cur.childNodes, b = next.childNodes;
    for (var i = 0; i < b.length; i++) {
      var nb = b[i], na = a[i];
      if (!na) { var c = nb.cloneNode(true); cur.appendChild(c); if (c.nodeType === 1) fresh.push(c); continue; }
      if (na.nodeType !== nb.nodeType || na.nodeName !== nb.nodeName) {
        var r = nb.cloneNode(true); cur.replaceChild(r, na); if (r.nodeType === 1) fresh.push(r); continue;
      }
      if (nb.nodeType !== 1) { if (na.nodeValue !== nb.nodeValue) na.nodeValue = nb.nodeValue; continue; }
      syncAttrs(na, nb); sync(na, nb, fresh);
    }
    while (a.length > b.length) cur.removeChild(cur.lastChild);
  }
  function render(html) {
    var p = split(html);
    if (modStyle.textContent !== p.css) modStyle.textContent = p.css;
    tpl.innerHTML = p.body;
    var fresh = [];
    sync(root, tpl.content, fresh);
    if (calm || !fresh.length) return;
    fresh.forEach(function (el, i) {
      el.classList.add('hb-live-fresh');
      el.style.animationDelay = Math.min(i, 6) * 45 + 'ms';
      el.addEventListener('animationend', function done(e) {
        if (e.target !== el || e.animationName !== 'hb-live-glow') return;
        el.classList.remove('hb-live-fresh');
        el.style.animationDelay = '';
        el.removeEventListener('animationend', done);
      });
    });
    var last = fresh[fresh.length - 1];
    if (last.scrollIntoView) last.scrollIntoView({ block: 'nearest' });
  }
  window.addEventListener('message', function (e) {
    var d = e.data;
    if (e.source !== parent || !d || d.__hbLive !== 1) return;
    render(String(d.html || ''));
  });
})();`;

const LIVE_CSS = `
html{scroll-behavior:smooth}
.hb-live-fresh{animation:hb-live-land 460ms cubic-bezier(.16,1,.3,1) both,hb-live-glow 1100ms ease-out both}
@keyframes hb-live-land{from{opacity:0;transform:translateY(6px) scale(.985);filter:blur(2px)}to{opacity:1;transform:none;filter:none}}
@keyframes hb-live-glow{0%{box-shadow:0 0 0 2px color-mix(in oklab,var(--accent) 55%,transparent)}100%{box-shadow:0 0 0 2px transparent}}
@media (prefers-reduced-motion:reduce){html{scroll-behavior:auto}.hb-live-fresh{animation:none}}
`;

/** The srcdoc of the preview sandbox: theme, base kit, renderer, no network. */
export function buildLiveBuildDocument({ tokens = {} } = {}) {
  return `<!doctype html>
<html><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${moduleCsp()}">
<meta name="viewport" content="width=device-width,initial-scale=1">
<style>${tokenCss(tokens)}</style>
<style>${BASE_KIT}</style>
<style>${LIVE_CSS}</style>
<style id="hb-live-style"></style>
</head><body><div id="hb-live-root"></div>
<script>${LIVE_RENDERER}</script>
</body></html>`;
}
