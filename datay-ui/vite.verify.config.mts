import type { UserConfig } from 'vite';

import base from './vite.config.mts';

// 仅用于本地联调：把开发代理指向 18080 上运行的 DataY 后端。
export default {
  ...(base as UserConfig),
  server: {
    ...(base as UserConfig).server,
    proxy: Object.fromEntries(
      Object.keys(((base as UserConfig).server?.proxy ?? {}) as Record<string, unknown>).map(key => [key, { target: 'http://localhost:18080' }]),
    ),
  },
} as UserConfig;
