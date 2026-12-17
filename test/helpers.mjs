// Загружает браузерный скрипт (public/*.js) в песочницу vm — без DOM и без сборки.
import { readFileSync } from 'node:fs';
import vm from 'node:vm';

export function loadBrowserScript(relPath) {
  const src = readFileSync(new URL(relPath, import.meta.url), 'utf8');
  const ctx = vm.createContext({ console });
  vm.runInContext(src, ctx, { filename: relPath });
  return ctx;
}
