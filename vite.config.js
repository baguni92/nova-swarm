import { defineConfig } from 'vite';
import fs from 'node:fs';
import path from 'node:path';

// 개발 전용: 페이지가 캔버스 스냅샷을 POST하면 디스크에 저장한다 (헤드리스 검증용).
function snapshotEndpoint() {
  return {
    name: 'snapshot-endpoint',
    apply: 'serve',
    configureServer(server) {
      server.middlewares.use('/__snapshot', (req, res) => {
        if (req.method !== 'POST') {
          res.statusCode = 405;
          return res.end();
        }
        const url = new URL(req.url, 'http://localhost');
        const name = (url.searchParams.get('name') || 'frame').replace(/[^\w-]/g, '');
        let body = '';
        req.on('data', (c) => (body += c));
        req.on('end', () => {
          const b64 = body.replace(/^data:image\/\w+;base64,/, '');
          const dir = path.resolve(server.config.root, '.snapshots');
          fs.mkdirSync(dir, { recursive: true });
          fs.writeFileSync(path.join(dir, `${name}.jpg`), Buffer.from(b64, 'base64'));
          res.end('ok');
        });
      });
    },
  };
}

export default defineConfig({
  plugins: [snapshotEndpoint()],
});
