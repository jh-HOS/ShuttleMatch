// P0 스파이크 전용 정적 서버: http://localhost:5173
import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';

const files = {
  '/': ['../docs/spike/spike.html', 'text/html; charset=utf-8'],
  '/vendor/supabase.js': ['../public/vendor/supabase.js', 'text/javascript; charset=utf-8'],
};

createServer(async (req, res) => {
  const entry = files[new URL(req.url, 'http://x').pathname];
  if (!entry) { res.writeHead(404).end('not found'); return; }
  try {
    res.writeHead(200, { 'content-type': entry[1] }).end(await readFile(new URL(entry[0], import.meta.url)));
  } catch (e) {
    res.writeHead(500).end(String(e));
  }
}).listen(5173, () => console.log('spike: http://localhost:5173'));
