import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, statSync, mkdirSync, rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { apply } from '../lib/index.js';

const here = dirname(fileURLToPath(import.meta.url));
const fixtures = join(here, 'fixtures');
const embedded = join(fixtures, 'embedded-multiline.pdf');
const nonEmbedded = join(fixtures, 'four-channel-nonembedded.pdf');
const outDir = join(here, '.tmp-render-out');

function buildTools() {
  const registry = {};
  const ctx = {
    tools: { register(tool) { registry[tool.name] = tool; return () => {}; } },
    systemPrompt: { section() { return () => {}; } },
    effect(fn) { fn(); return () => {}; }
  };
  apply(ctx);
  return registry;
}

const tools = buildTools();

test('pdf_info: embedded-font PDF is detected as embedded', async () => {
  const info = await tools.pdf_info.execute({ path: embedded });
  assert.equal(info.error, undefined);
  assert.equal(info.pageCount, 1);
  assert.ok(info.fonts.length > 0, 'expected at least one font');
  for (const font of info.fonts) {
    assert.equal(font.embedded, true, `expected embedded font, got ${JSON.stringify(font)}`);
  }
});

test('pdf_extract_text: embedded PDF has multi-line plain text (transform[4]/[5] fix)', async () => {
  const result = await tools.pdf_extract_text.execute({ path: embedded, page: 1 });
  assert.equal(result.error, undefined);
  const text = result.pages[0].text;
  assert.ok(text.includes('Title Line One'), `missing title in: ${text}`);
  assert.ok(text.includes('Top text'), `missing Top text in: ${text}`);
  assert.ok(text.includes('Middle text'), `missing Middle text in: ${text}`);
  assert.ok(text.includes('Bottom text'), `missing Bottom text in: ${text}`);
  assert.ok(text.split('\n').length >= 4, `expected >= 4 lines, got: ${JSON.stringify(text)}`);
});

test('pdf_extract_text: embedded PDF withPosition has >= 4 distinct y rows', async () => {
  const result = await tools.pdf_extract_text.execute({ path: embedded, page: 1, withPosition: true });
  assert.equal(result.error, undefined);
  const rows = result.pages[0].rows;
  assert.ok(rows.length >= 4, `expected >= 4 rows, got ${rows.length}`);
  const distinctY = new Set(rows.map((row) => row.y));
  assert.ok(distinctY.size >= 4, `expected >= 4 distinct y values, got ${JSON.stringify([...distinctY])}`);
  const joined = rows.map((row) => row.text).join('\n');
  assert.ok(joined.includes('Title Line One'), 'title lost in positioned output');
});

test('pdf_info: non-embedded PDF is detected as non-embedded', async () => {
  const info = await tools.pdf_info.execute({ path: nonEmbedded });
  assert.equal(info.error, undefined);
  assert.equal(info.pageCount, 1);
  assert.ok(info.fonts.length > 0, 'expected at least one font');
  for (const font of info.fonts) {
    assert.equal(font.embedded, false, `expected non-embedded font, got ${JSON.stringify(font)}`);
  }
});

test('pdf_extract_text: non-embedded PDF regression (own parser)', async () => {
  const result = await tools.pdf_extract_text.execute({ path: nonEmbedded, page: 1, withPosition: true });
  assert.equal(result.error, undefined);
  const text = result.pages[0].text;
  assert.ok(text.includes('VDD'), `missing VDD in: ${text}`);
  assert.ok(text.includes('3.3V'), `missing 3.3V in: ${text}`);
  const rows = result.pages[0].rows;
  assert.ok(rows.length >= 20, `expected >= 20 rows, got ${rows.length}`);
  const distinctY = new Set(rows.map((row) => row.y));
  assert.ok(distinctY.size >= 20, `expected >= 20 distinct y values, got ${distinctY.size}`);
  assert.ok(rows[0].y > rows[rows.length - 1].y, 'rows should be sorted by y descending');
});

test('pdf_render_page: both engines produce a PNG', async () => {
  mkdirSync(outDir, { recursive: true });
  try {
    const embeddedRender = await tools.pdf_render_page.execute({ path: embedded, page: 1, scale: 1, outDir });
    assert.equal(embeddedRender.error, undefined);
    assert.equal(embeddedRender.engine, 'pdfjs');
    assert.ok(existsSync(embeddedRender.path), `missing ${embeddedRender.path}`);
    assert.ok(statSync(embeddedRender.path).size > 500);

    const sysRender = await tools.pdf_render_page.execute({ path: nonEmbedded, page: 1, scale: 1, outDir });
    assert.equal(sysRender.error, undefined);
    assert.equal(sysRender.engine, 'sysfont');
    assert.ok(existsSync(sysRender.path), `missing ${sysRender.path}`);
    assert.ok(statSync(sysRender.path).size > 500);
  } finally {
    rmSync(outDir, { recursive: true, force: true });
  }
});

test('pdf-core: loads pdfjs-dist under hoisted node_modules layout', async () => {
  const fs = await import('node:fs');
  const os = await import('node:os');
  const pathMod = await import('node:path');
  const { pathToFileURL, fileURLToPath } = await import('node:url');
  const testDir = pathMod.dirname(fileURLToPath(import.meta.url));
  const tmpRoot = fs.mkdtempSync(pathMod.join(os.tmpdir(), 'dsh-pdf-hoisted-'));
  try {
    const hoistedNm = pathMod.join(tmpRoot, 'node_modules');
    fs.mkdirSync(hoistedNm, { recursive: true });
    const repoNm = pathMod.resolve(testDir, '..', 'node_modules');
    fs.symlinkSync(pathMod.join(repoNm, 'pdfjs-dist'), pathMod.join(hoistedNm, 'pdfjs-dist'), 'dir');
    fs.symlinkSync(pathMod.join(repoNm, '@napi-rs'), pathMod.join(hoistedNm, '@napi-rs'), 'dir');

    const pkgDir = pathMod.join(tmpRoot, 'packages', 'dsh-pdf');
    fs.mkdirSync(pathMod.join(pkgDir, 'lib'), { recursive: true });
    fs.writeFileSync(pathMod.join(pkgDir, 'package.json'), JSON.stringify({ type: 'module' }));
    fs.copyFileSync(pathMod.resolve(testDir, '..', 'lib', 'pdf-core.js'), pathMod.join(pkgDir, 'lib', 'pdf-core.js'));

    const mod = await import(pathToFileURL(pathMod.join(pkgDir, 'lib', 'pdf-core.js')).href);
    assert.equal(typeof mod.extractText, 'function');
    const info = await mod.pdfInfo(pathMod.join(testDir, 'fixtures', 'embedded-multiline.pdf'));
    assert.equal(info.pageCount, 1);
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('recoverUtf8AsGbk: recovers WPS UTF-8-as-GBK mojibake without altering normal text', async () => {
  const mod = await import('../lib/pdf-core.js');
  assert.equal(typeof mod.recoverUtf8AsGbk, 'function');
  assert.equal(
    mod.recoverUtf8AsGbk('椤圭洰鎸変笁鏈熺粍缁囧疄鏂斤細'),
    '项目按三期组织实施：'
  );
  assert.equal(
    mod.recoverUtf8AsGbk('椤圭洰鎸変笁鏈熺粍缁囧疄鏂斤細涓€鏈熶互涓诲共閬撳強瀹夊叏闅愭偅闆嗕腑璺涓轰富'),
    '项目按三期组织实施：一期以主干道及安全隐患集中路段为主'
  );
  assert.equal(
    mod.recoverUtf8AsGbk('项目按三期组织实施：一期以主干道及安全隐患集中路段为主'),
    '项目按三期组织实施：一期以主干道及安全隐患集中路段为主'
  );
  assert.equal(mod.recoverUtf8AsGbk('Hello PDF 123'), 'Hello PDF 123');
});
