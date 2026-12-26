// Local preview: the real README.md in light and dark, at GitHub's README width.
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const root = new URL('../', import.meta.url);
const port = Number(process.env.PORT ?? 4321);
const column = (readme, theme) => `<section class="${theme}"><h2>${theme}</h2><article>${
  readme.replace(/<source[^>]*>/g, '').replaceAll('-light.svg', `-${theme}.svg`)}</article></section>`;

createServer(async (req, res) => {
  const path = new URL(req.url, 'http://localhost').pathname;
  try {
    if (/^\/profile\/cards\/[\w-]+\.svg$/.test(path)) {
      const svg = await readFile(new URL(`.${path}`, root));
      res.writeHead(200, { 'content-type': 'image/svg+xml', 'cache-control': 'no-store' });
      return res.end(svg);
    }
    if (path !== '/') { res.writeHead(404); return res.end('Not found'); }
    const readme = await readFile(new URL('README.md', root), 'utf8');
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' });
    res.end(`<!doctype html><meta charset="utf-8"><title>Profile preview</title><style>
      body{margin:0;display:flex;font:16px/1.5 -apple-system,"Segoe UI",sans-serif}
      section{flex:1 0 auto;padding:24px}article{width:846px;margin:auto}h2{font-size:14px;text-align:center;margin:0 0 16px}
      p{margin:0 0 16px}img{max-width:100%}
      .light{background:#fff;color:#1f2328}.dark{background:#0d1117;color:#f0f6fc}</style>
      ${column(readme, 'dark')}${column(readme, 'light')}`);
  } catch (e) { res.writeHead(500); res.end(String(e)); }
}).listen(port, '127.0.0.1', () => console.log(`Preview: http://localhost:${port}`));
