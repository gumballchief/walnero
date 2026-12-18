// The iPhone app's one page: the wallet engine and the screens together.
import './chrome-shim';
import '@/theme.css';
import '@/look.css';
import './app.css';
import './swipe-back';
import '@/entrypoints/offscreen/main';
import { createRoot } from 'react-dom/client';
import { call, firstView } from '@/wallet/client';
import { loadLanguage, savedLanguage } from '@/i18n';

// Test builds only (vite build --mode test), like the extension popup: scripts drive the engine directly.
if (import.meta.env.MODE === 'test') (window as any).walnero = { call };

// When the iPhone keyboard opens, iOS nudges the page up to keep the field in view. Put it back when typing ends.
addEventListener('focusout', () => setTimeout(() => { if (!document.activeElement?.matches('input, textarea')) window.scrollTo(0, 0); }, 60));

// Works out the first frame before drawing anything, so there's never a loading screen to flash past.
// The chosen language loads alongside it; the screens come after so every word is in that language.
Promise.all([firstView(), loadLanguage(savedLanguage())]).then(async ([first]) => {
  const { default: App } = await import('@/screens/App');
  createRoot(document.getElementById('root')!).render(<App first={first} />);
});
