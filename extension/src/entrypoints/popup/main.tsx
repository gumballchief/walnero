import { createRoot } from 'react-dom/client';
import '@/theme.css';
import '@/look.css';
import { call, firstView } from '@/wallet/client';
import { loadLanguage, savedLanguage } from '@/i18n';

if (import.meta.env.MODE === 'test' || import.meta.env.MODE === 'mainnet-test') (window as any).walnero = { call };

// Works out the first frame before drawing anything, so there's never a loading screen to flash past.
performance.mark('walnero-script');
// The chosen language loads alongside the first frame's data; the screens come after it so every word is in that language.
Promise.all([firstView(), loadLanguage(savedLanguage())]).then(async ([first]) => {
  const { default: App } = await import('@/screens/App');
  performance.mark('walnero-view');
  createRoot(document.getElementById('root')!).render(<App first={first} />);
  requestAnimationFrame(() => requestAnimationFrame(() => performance.mark('walnero-painted')));
});
