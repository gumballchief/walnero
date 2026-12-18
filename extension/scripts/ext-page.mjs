// Opens Walnero's Chrome extension in the real Chrome installed on this machine (headless) and hands back a page with the slice of
// Playwright's API the phone tests use, so the same tests run against the extension popup:
//   node scripts/phone-coins-test.mjs --ext       (uses .output/chrome-mv3-mainnet, from npm run build:mainnet)
// Chrome no longer accepts --load-extension, so the extension goes in through Chrome's debugging pipe (Extensions.loadUnpacked),
// which Puppeteer drives. Each run gets a fresh, throwaway Chrome profile.
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const CHROME = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
// Puppeteer isn't a Walnero dependency; borrow a copy from another project on the same machine.
const puppeteer = createRequire(path.resolve(import.meta.dirname, '../../../demo-factory/package.json'))('puppeteer-core');

export async function openExtension({ build = '.output/chrome-mv3-mainnet', width = 380, height = 600 } = {}) {
  const dir = path.resolve(import.meta.dirname, '..', build);
  if (!fs.existsSync(path.join(dir, 'manifest.json'))) throw new Error(`No extension build at ${dir}; run npm run build:mainnet first`);
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'walnero-ext-'));
  const browser = await puppeteer.launch({ executablePath: CHROME, headless: true, pipe: true, enableExtensions: true, userDataDir: profile });
  const id = await browser.installExtension(dir);
  const raw = await browser.newPage();
  await raw.setViewport({ width, height, deviceScaleFactor: 2 });
  raw.setDefaultTimeout(30000);

  const sel = (testid) => `[data-testid="${testid}"]`;
  const visible = async (s, ms) => raw.waitForSelector(s, { visible: true, timeout: ms });
  const element = (s) => ({
    // Scrolled to the middle first, like a person would, so a row under the tab bar isn't tapped through it.
    click: async () => {
      const el = await visible(s);
      await el.evaluate((node) => node.scrollIntoView({ block: 'center' }));
      await new Promise((r) => setTimeout(r, 150));
      await el.click();
    },
    // Sets the value the way typing would, so React sees the change.
    fill: async (value) => {
      const el = await visible(s);
      await el.evaluate((node, v) => {
        const proto = node instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
        Object.getOwnPropertyDescriptor(proto, 'value').set.call(node, v);
        node.dispatchEvent(new Event('input', { bubbles: true }));
      }, value);
    },
    isVisible: async () => raw.$eval(s, (el) => !!(el.offsetWidth || el.offsetHeight || el.getClientRects().length) && getComputedStyle(el).visibility !== 'hidden').catch(() => false),
    innerText: async () => (await raw.waitForSelector(s)).evaluate((el) => el.innerText),
    getAttribute: async (name) => (await raw.waitForSelector(s)).evaluate((el, n) => el.getAttribute(n), name),
    waitFor: async ({ timeout = 30000 } = {}) => { await visible(s, timeout); },
    evaluate: async (fn, arg) => (await raw.waitForSelector(s)).evaluate(fn, arg),
    count: async () => (await raw.$$(s)).length,
  });

  const page = {
    raw,
    id,
    getByTestId: (testid) => element(sel(testid)),
    locator: (s) => element(s),
    goto: () => raw.goto(`chrome-extension://${id}/popup.html`),
    waitForTimeout: (ms) => new Promise((r) => setTimeout(r, ms)),
    screenshot: (opts) => raw.screenshot(opts),
    on: (event, fn) => raw.on(event, fn),
  };
  const close = async () => { await browser.close(); fs.rmSync(profile, { recursive: true, force: true }); };
  return { page, browser, close };
}
