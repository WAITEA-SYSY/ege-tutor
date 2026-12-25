// Тесты модуля локальной модели (без реальной загрузки 2,5 ГБ).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createLocalLlm, LOCAL_MODEL_ID, LOCAL_MODEL_BYTES, LOCAL_MODEL_FILE, LOCAL_PROVIDER, LOCAL_MODEL_LABEL,
} from '../lib/local-llm.mjs';

test('local-llm: до установки статус «не установлена» и корректные поля', () => {
  const dir = mkdtempSync(join(tmpdir(), 'ege-local-llm-'));
  try {
    const llm = createLocalLlm({ appDir: dir, port: 7799 });
    assert.equal(llm.isInstalled(), false);
    const st = llm.status();
    assert.equal(st.provider, LOCAL_PROVIDER);
    assert.equal(st.model, `local/${LOCAL_MODEL_ID}`);
    assert.equal(st.label, LOCAL_MODEL_LABEL);
    assert.equal(st.modelFile, LOCAL_MODEL_FILE);
    assert.equal(st.modelBytes, LOCAL_MODEL_BYTES);
    assert.equal(st.installed, false);
    assert.equal(st.state, 'not_installed');
    assert.equal(st.error, '');
    assert.equal(st.progress, null);
    assert.equal(st.partialBytes, 0);
    assert.equal(st.baseURL, 'http://127.0.0.1:7799/v1');
    assert.equal(st.dir, 'local-llm');
    assert.ok(st.approxBytes > LOCAL_MODEL_BYTES, 'полный размер с runtime больше модели');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local-llm: resolveRuntime выбирает свежий релиз с Vulkan и CPU для Windows x64', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ege-local-llm-'));
  try {
    const llm = createLocalLlm({ appDir: dir, port: 7799 });
    const fakeFetch = async () => ({
      ok: true,
      async json() {
        return [
          { tag_name: 'v1.2.0', assets: [{ name: 'nightly-tag.txt', size: 1, browser_download_url: 'https://example.com/n' }] },
          { tag_name: 'b99999', assets: [
            { name: 'llama-b99999-bin-win-cpu-x64.zip', size: 123, browser_download_url: 'https://example.com/cpu.zip' },
            { name: 'llama-b99999-bin-win-vulkan-x64.zip', size: 456, browser_download_url: 'https://example.com/vk.zip' },
          ] },
        ];
      },
    });
    const rt = await llm._internal.resolveRuntime(fakeFetch);
    assert.equal(rt.tag, 'b99999');
    assert.equal(rt.assets.cpu.url, 'https://example.com/cpu.zip');
    assert.equal(rt.assets.vulkan.url, 'https://example.com/vk.zip');
    assert.equal(rt.assets.vulkan.size, 456);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('local-llm: при недоступности GitHub API используется закреплённый runtime', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ege-local-llm-'));
  try {
    const llm = createLocalLlm({ appDir: dir, port: 7799 });
    const badFetch = async () => { throw new Error('нет сети'); };
    const rt = await llm._internal.resolveRuntime(badFetch);
    assert.match(rt.tag, /^b\d+$/);
    assert.match(rt.assets.cpu.url, /bin-win-cpu-x64\.zip$/);
    assert.match(rt.assets.vulkan.url, /bin-win-vulkan-x64\.zip$/);
    assert.ok(rt.assets.cpu.size > 0 && rt.assets.vulkan.size > 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('providers.json: локальная модель зарегистрирована и не заявляет vision', () => {
  const providers = JSON.parse(readFileSync(new URL('../providers.json', import.meta.url), 'utf8'));
  const local = providers.find((m) => m.provider === LOCAL_PROVIDER);
  assert.ok(local, 'нет записи local в providers.json');
  assert.equal(local.model, LOCAL_MODEL_ID);
  assert.equal(local.vision, false);
  assert.match(local.note, /без ключа/i);
});
