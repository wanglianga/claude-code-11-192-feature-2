import { defineConfig, type Plugin } from 'vite';
import react from '@vitejs/plugin-react';

// public/screen/ 是本轮交付的双窗解释系统（独立静态 ESM 页面）。
// Vite dev/preview 的 SPA 回退会把目录 URL `/screen/` 回退到根 index.html（复核席），
// 这里在中间件层把 `/screen` 与 `/screen/` 内部重写到 `/screen/index.html`，
// 同时保留 `?audience` 查询（观众屏模式由页面读取 location.search 决定）。
// 生产构建产物由静态服务器/nginx 的目录索引正常返回，不依赖本插件。
function screenDirectoryIndex(): Plugin {
  const rewrite = (req: { url?: string }, _res: unknown, next: () => void) => {
    const raw = req.url ?? '';
    const queryAt = raw.indexOf('?');
    const pathname = queryAt === -1 ? raw : raw.slice(0, queryAt);
    const search = queryAt === -1 ? '' : raw.slice(queryAt);
    if (pathname === '/screen' || pathname === '/screen/') {
      req.url = `/screen/index.html${search}`;
    }
    next();
  };
  return {
    name: 'screen-directory-index',
    configureServer(server) {
      server.middlewares.use(rewrite);
    },
    configurePreviewServer(server) {
      server.middlewares.use(rewrite);
    },
  };
}

export default defineConfig({
  plugins: [react(), screenDirectoryIndex()],
  base: './',
  build: { target: 'esnext' },
});
