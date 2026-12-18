// Collects every piece of English Walnero shows, for translation: each t('...') in the code, plus the engine's fixed error
// messages (the screens pass those through t() when they show them). Writes src/i18n/keys.json.
//   node scripts/i18n-keys.mjs            (then the swarm's translate job fills src/i18n/lang/<code>.json)
import fs from 'node:fs';
import path from 'node:path';

const SRC = path.resolve(import.meta.dirname, '../src');
const files = [];
const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) { if (e.name !== 'lang') walk(p); } else if (/\.(ts|tsx)$/.test(e.name)) files.push(p); } };
walk(SRC);

// A JS string literal's value: '...' or "..." with the usual escapes.
const unquote = (lit) => JSON.parse(lit[0] === '"' ? lit : '"' + lit.slice(1, -1).replace(/\\'/g, "'").replace(/"/g, '\\"') + '"');
// One line only, so an apostrophe in a comment can't start a "string" that runs on into the code.
const STR = String.raw`("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*')`;
const keys = new Map();
for (const f of files) {
  const text = fs.readFileSync(f, 'utf8');
  const rel = path.relative(SRC, f).replaceAll('\\', '/');
  for (const m of text.matchAll(new RegExp(String.raw`\bt\(\s*` + STR, 'g'))) keys.set(unquote(m[1]), keys.get(unquote(m[1])) ?? rel);
  // Engine messages people see: new Error('...') with no ${...} inside.
  if (!rel.startsWith('screens/')) for (const m of text.matchAll(new RegExp(String.raw`new Error\(\s*` + STR + String.raw`\s*\)`, 'g'))) {
    const v = unquote(m[1]);
    if (/[a-z]{2}/i.test(v) && /\s/.test(v) && !keys.has(v)) keys.set(v, rel);
  }
}
// Text shown through t(variable): Help's questions and answers, currency names, and the fixed words of request previews.
const literals = (text) => [...text.matchAll(new RegExp(STR, 'g'))].map((m) => unquote(m[1]));
const app = fs.readFileSync(path.join(SRC, 'screens/App.tsx'), 'utf8');
const help = app.slice(app.indexOf('const HELP = ['), app.indexOf('];', app.indexOf('const HELP = [')));
for (const v of literals(help)) if (/\s/.test(v)) keys.set(v, keys.get(v) ?? 'screens/App.tsx');
for (const m of fs.readFileSync(path.join(SRC, 'wallet/fiat.ts'), 'utf8').matchAll(new RegExp(String.raw`name:\s*` + STR, 'g'))) keys.set(unquote(m[1]), 'wallet/fiat.ts');
for (const f of ['dapp/ethpreview.ts', 'dapp/solpreview.ts', 'wallet/notify.ts', 'wallet/payuri.ts']) for (const v of literals(fs.readFileSync(path.join(SRC, f), 'utf8'))) if (/^[A-Z][a-z]/.test(v) && !/[+$]|^0x/.test(v) && v.length < 120 && !keys.has(v)) keys.set(v, f);
const list = [...keys.keys()].sort((a, b) => a.localeCompare(b));
fs.writeFileSync(path.join(SRC, 'i18n/keys.json'), JSON.stringify(list, null, 1) + '\n');
console.log(`${list.length} strings (${[...keys.values()].filter((v) => v === 'screens/App.tsx').length} from the screens, the rest from the engine)`);
