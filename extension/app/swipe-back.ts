// Swipe in from the left edge to go back, like any iPhone app. The screen follows the finger; letting go past the middle,
// or with a quick flick, does exactly what the Back arrow does, and letting go early slides it back into place. It works
// wherever the Back arrow can be tapped and nowhere else, so a pop-up over the screen (which covers the arrow) blocks it.
const EDGE = 24; // how close to the left edge the finger has to land, in points
const reduce = matchMedia('(prefers-reduced-motion: reduce)');

// The Back arrow of the screen in front, if a tap could reach it right now.
function backArrow() {
  const b = [...document.querySelectorAll<HTMLButtonElement>('.screen [data-testid="back"]')].pop();
  const r = b?.getBoundingClientRect();
  if (!b || !r?.width) return null;
  const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
  return hit && b.contains(hit) ? b : null;
}

type Swipe = { id: number; x0: number; y0: number; screen: HTMLElement; back: HTMLButtonElement; on: boolean; trail: { x: number; t: number }[] };
let swipe: Swipe | null = null;

const touchOf = (e: TouchEvent) => [...e.changedTouches].find((t) => t.identifier === swipe?.id);
const plain = (el: HTMLElement) => { el.style.transition = el.style.transform = el.style.boxShadow = el.style.willChange = ''; };

addEventListener('touchstart', (e) => {
  if (swipe || e.touches.length !== 1) return;
  const p = e.touches[0];
  if (p.clientX > EDGE) return;
  const back = backArrow();
  const screen = back?.closest<HTMLElement>('.screen');
  if (back && screen) swipe = { id: p.identifier, x0: p.clientX, y0: p.clientY, screen, back, on: false, trail: [{ x: p.clientX, t: e.timeStamp }] };
}, { capture: true, passive: true });

addEventListener('touchmove', (e) => {
  const p = swipe && touchOf(e);
  if (!swipe || !p) return;
  const dx = p.clientX - swipe.x0, dy = p.clientY - swipe.y0;
  if (!swipe.on) {
    // Mostly up or down: it's a scroll, so let it be one.
    if (Math.abs(dy) >= Math.abs(dx)) { if (Math.abs(dy) > 8) swipe = null; return; }
    // Mostly sideways: hold the page still (iPhone starts a scroll on the first move it isn't told to skip).
    e.preventDefault();
    if (dx < 8) return;
    swipe.on = true;
    (document.activeElement as HTMLElement | null)?.blur?.();
    Object.assign(swipe.screen.style, { transition: 'none', willChange: 'transform', boxShadow: '-16px 0 36px rgba(0, 0, 0, .35)' });
  }
  e.preventDefault();
  e.stopPropagation(); // the price chart under the finger doesn't scrub while the screen is being pulled
  swipe.screen.style.transform = `translate3d(${Math.max(0, dx)}px, 0, 0)`;
  swipe.trail.push({ x: p.clientX, t: e.timeStamp });
  if (swipe.trail.length > 5) swipe.trail.shift();
}, { capture: true, passive: false });

function letGo(e: TouchEvent) {
  const p = swipe && touchOf(e);
  if (!swipe || !p) return;
  const s = swipe;
  swipe = null;
  if (!s.on) return;
  const dx = Math.max(0, p.clientX - s.x0);
  const from = s.trail[0];
  const speed = (p.clientX - from.x) / Math.max(1, e.timeStamp - from.t); // points per millisecond
  const goBack = e.type === 'touchend' && (dx > innerWidth * 0.45 || (speed > 0.35 && dx > 40));
  if (reduce.matches) { plain(s.screen); if (goBack) s.back.click(); return; }
  s.screen.style.transition = 'transform .22s cubic-bezier(.2, 0, 0, 1)';
  s.screen.style.transform = `translate3d(${goBack ? innerWidth : 0}px, 0, 0)`;
  setTimeout(() => {
    if (!goBack) return plain(s.screen);
    s.back.click();
    // The screen behind slides in from the left as the old one leaves, the way iPhone apps do it.
    requestAnimationFrame(() => {
      plain(s.screen);
      [...document.querySelectorAll<HTMLElement>('.screen')].pop()?.animate(
        [{ transform: 'translate3d(-28%, 0, 0)', opacity: 0.4 }, { transform: 'none', opacity: 1 }],
        { duration: 260, easing: 'cubic-bezier(.2, 0, 0, 1)' },
      );
    });
  }, 220);
}
addEventListener('touchend', letGo, { capture: true });
addEventListener('touchcancel', letGo, { capture: true });
