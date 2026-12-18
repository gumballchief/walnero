// Renders one real Walnero screen at a time (from src/screens/App.tsx) so unit/screens.test.ts can drive it in Chromium.
import { createRoot } from 'react-dom/client';
import App, { ApproveScreen, CoinReceiveScreen, SendScreen, SwapScreen, TxScreen } from '@/screens/App';

const SCREENS: Record<string, any> = { ApproveScreen, CoinReceiveScreen, SendScreen, SwapScreen, TxScreen };
const Head = ({ title }: { title?: string }) => <div data-testid="head">{title}</div>;
const root = createRoot(document.getElementById('root')!);

// show('CoinReceiveScreen', props): renders it, or updates its props if it's already showing (like the app switching coins).
(window as any).show = (name: string, props: Record<string, unknown> = {}) => {
  const Screen = SCREENS[name];
  root.render(<Screen Head={Head} onBack={() => {}} onSent={() => {}} {...props} />);
};
// showApp(first): the whole app, as the popup starts it (first = what client.ts firstView() would have read).
(window as any).showApp = (first: unknown) => root.render(<App first={first as any} />);
(window as any).ready = true;
