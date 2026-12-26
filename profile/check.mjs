// Checks every card: valid XML, no scripts, nothing loaded from outside.
import { readFile, readdir, stat } from 'node:fs/promises';
import { XMLValidator } from 'fast-xml-parser';

const here = (p) => new URL(p, import.meta.url);
const bad = [];
let total = 0;
const files = (await readdir(here('./cards/'))).filter((f) => f.endsWith('.svg'));
for (const f of files) {
  const s = await readFile(here(`./cards/${f}`), 'utf8');
  total += s.length;
  const ok = XMLValidator.validate(s);
  if (ok !== true) bad.push(`${f}: ${ok.err.msg} (line ${ok.err.line})`);
  const markup = s.replace(/base64,[^)]*/g, '');
  if (/<script|<foreignObject|\son\w+=|NaN|undefined/i.test(markup)) bad.push(`${f}: script or broken value`);
  if (/https?:/.test(markup.replace('http://www.w3.org/2000/svg', '')) || /url\((?!data:)/.test(markup)) bad.push(`${f}: outside file`);
}
const readme = await readFile(here('../README.md'), 'utf8');
for (const [, p] of readme.matchAll(/(?:src|srcset)="([^"]+)"/g)) await stat(here(`../${p}`)).catch(() => bad.push(`README: missing ${p}`));
if ((readme.match(/<img /g) ?? []).length !== (readme.match(/alt="[^"]+"/g) ?? []).length) bad.push('README: image without alt text');
if (!files.length) bad.push('no cards found');
console.log(bad.length ? bad.join('\n') : `${files.length} cards OK, ${Math.round(total / 1024)} KB in total.`);
process.exit(bad.length ? 1 : 0);
