import { test, expect } from '@playwright/test';
import * as fs from 'node:fs';
import * as path from 'node:path';
import * as crypto from 'node:crypto';

const SANDBOX_TERM_DIR = '/home/z/work/hanzo/cloud/apps/sandbox/term';
const CLI_TERM_DIR = '/home/z/work/hanzo/cli/assets/term';
const HANZO_FONT_WOFF2 = '/home/z/work/hanzo/font/packages/zen/dist/fonts/zen-mono/ZenMono-Variable.woff2';
const EXPECTED_ZEN_MONO_SHA256 = 'cd9c3af06cfec61d02976648aa651548ca2543a730b8ff5a7ee6fc763803f984';

function buildSandboxPage(initScript: string): string {
  const html = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'page.html'), 'utf8');
  const css = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'xterm.css'), 'utf8');
  const xterm = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'xterm.js'), 'utf8');
  const fit = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'fit.js'), 'utf8');
  const fontB64 = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'font.woff2')).toString('base64');
  return html
    .replace('<head>', () => `<head><script>${initScript}</script>`)
    .replace('__CSS__', () => css)
    .replace('__XTERM__', () => xterm + `\n;(() => { const origOpen = Terminal.prototype.open; Terminal.prototype.open = function(el) { window.__term = this; return origOpen.call(this, el); }; })();\n`)
    .replace('__FIT__', () => fit)
    .replace('__FONT__', () => fontB64);
}

test.describe('Zen Mono terminal typography, character geometry, and slow-network font loading', () => {
  test('single source of truth: sandbox and CLI font binaries match @hanzo/font ZenMono-Variable.woff2', () => {
    const upstream = fs.readFileSync(HANZO_FONT_WOFF2);
    const sandboxFont = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'font.woff2'));
    const cliFont = fs.readFileSync(path.join(CLI_TERM_DIR, 'font.woff2'));

    const sha = (buf: Buffer) => crypto.createHash('sha256').update(buf).digest('hex');
    expect(sha(upstream)).toBe(EXPECTED_ZEN_MONO_SHA256);
    expect(sha(sandboxFont)).toBe(EXPECTED_ZEN_MONO_SHA256);
    expect(sha(cliFont)).toBe(EXPECTED_ZEN_MONO_SHA256);
  });

  test('character geometry: box drawing, Powerline, Unicode alignment, cursor placement, and resize on Zen Mono', async ({ page }) => {
    await page.setViewportSize({ width: 960, height: 600 });

    const mockWsScript = `
      window.__sentFrames = [];
      class MockWebSocket {
        static OPEN = 1;
        readyState = 1;
        binaryType = 'arraybuffer';
        onopen = null;
        onmessage = null;
        onclose = null;
        onerror = null;
        constructor(url) {
          window.__ws = this;
          setTimeout(() => { if (this.onopen) this.onopen(); }, 10);
        }
        send(data) {
          window.__sentFrames.push(data);
        }
        close() {}
      }
      window.WebSocket = MockWebSocket;
    `;

    const assembled = buildSandboxPage(mockWsScript);

    await page.setContent(assembled, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => {
      const w = window as unknown as { __ws?: unknown; __term?: { cols: number }; __sentFrames?: unknown[] };
      return Boolean(w.__ws && w.__term && (w.__sentFrames?.length ?? 0) > 0);
    });

    const geometry = await page.evaluate(async () => {
      await document.fonts.ready;
      await document.fonts.load("13px 'Zen Mono'");
      const fontLoaded = document.fonts.check("13px 'Zen Mono'");
      const term = (window as unknown as {
        __term: {
          options: { fontFamily: string; fontSize: number };
          cols: number;
          rows: number;
          buffer: {
            active: {
              cursorX: number;
              cursorY: number;
              getLine: (y: number) => { translateToString: (trim?: boolean) => string } | undefined;
            };
          };
          _core: {
            _renderService: {
              dimensions: {
                css: { cell: { width: number; height: number } };
              };
            };
          };
        };
        __ws: { onmessage: (e: { data: ArrayBuffer }) => void };
      }).__term;
      const ws = (window as unknown as { __ws: { onmessage: (e: { data: ArrayBuffer }) => void } }).__ws;

      const writeSync = (text: string) =>
        new Promise<void>((resolve) => {
          const bytes = new TextEncoder().encode(text);
          ws.onmessage({ data: bytes.buffer });
          setTimeout(resolve, 40);
        });

      const payload = [
        '┌──────────────┬──────────────┐\r\n',
        '│ Box Drawing  │ █▓▒░ Blocks  │\r\n',
        '├──────────────┼──────────────┤\r\n',
        '│ Powerline    │ \ue0b0 \ue0a0 main \ue0b2   │\r\n',
        '└──────────────┴──────────────┘\r\n',
        '0123456789ABCDEF===PROMPT>>>',
      ].join('');

      await writeSync(payload);

      const buf = term.buffer.active;
      const lines = [0, 1, 2, 3, 4, 5].map((i) => buf.getLine(i)?.translateToString(true) ?? '');
      const cell = term._core._renderService.dimensions.css.cell;

      return {
        fontLoaded,
        fontFamily: term.options.fontFamily,
        colsBeforeResize: term.cols,
        rowsBeforeResize: term.rows,
        cellWidth: cell.width,
        cellHeight: cell.height,
        cursorX: buf.cursorX,
        cursorY: buf.cursorY,
        lines,
      };
    });

    expect(geometry.fontLoaded).toBe(true);
    expect(geometry.fontFamily).toContain('Zen Mono');
    expect(geometry.fontFamily).not.toContain('Geist Mono');
    expect(geometry.cellWidth).toBeGreaterThan(5);
    expect(geometry.cellWidth).toBeLessThan(12);
    expect(geometry.cellHeight).toBeGreaterThan(12);

    // Box drawing, block elements, Powerline symbols, and cursor placement
    expect(geometry.lines[0]).toBe('┌──────────────┬──────────────┐');
    expect(geometry.lines[1]).toBe('│ Box Drawing  │ █▓▒░ Blocks  │');
    expect(geometry.lines[2]).toBe('├──────────────┼──────────────┤');
    expect(geometry.lines[3]).toContain('\ue0b0 \ue0a0 main \ue0b2');
    expect(geometry.lines[4]).toBe('└──────────────┴──────────────┘');
    expect(geometry.lines[5]).toBe('0123456789ABCDEF===PROMPT>>>');
    // Top and bottom box borders have identical column width (31 chars)
    expect(geometry.lines[0].length).toBe(31);
    expect(geometry.lines[4].length).toBe(31);
    // Cursor is positioned right after the 28-char prompt on row 5
    expect(geometry.cursorY).toBe(5);
    expect(geometry.cursorX).toBe(28);

    // Verify ResizeObserver recalculates cols & rows cleanly
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.waitForFunction(
      ({ prevCols, prevRows }) => {
        const term = (window as unknown as { __term: { cols: number; rows: number } }).__term;
        return term.cols > prevCols && term.rows > prevRows;
      },
      { prevCols: geometry.colsBeforeResize, prevRows: geometry.rowsBeforeResize }
    );
    const afterResize = await page.evaluate(() => {
      const term = (window as unknown as { __term: { cols: number; rows: number } }).__term;
      return { cols: term.cols, rows: term.rows };
    });
    expect(afterResize.cols).toBeGreaterThan(geometry.colsBeforeResize);
    expect(afterResize.rows).toBeGreaterThan(geometry.rowsBeforeResize);
  });

  test('slow network condition: xterm.js recalculates character measurements and clears glyph atlas when Zen Mono finishes loading late', async ({ page }) => {
    await page.setViewportSize({ width: 900, height: 500 });

    const xtermCSS = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'xterm.css'), 'utf8');
    const xtermJS = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'xterm.js'), 'utf8');
    const fitJS = fs.readFileSync(path.join(SANDBOX_TERM_DIR, 'fit.js'), 'utf8');
    const zenMonoB64 = fs.readFileSync(HANZO_FONT_WOFF2).toString('base64');

    const slowPage = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<style>
${xtermCSS}
html, body, #term { margin: 0; width: 100%; height: 100%; background: #0a0a0a; }
</style>
</head>
<body>
<div id="term"></div>
<script>${xtermJS}</script>
<script>${fitJS}</script>
</body>
</html>`;

    await page.setContent(slowPage, { waitUntil: 'domcontentloaded' });

    const result = await page.evaluate(async (fontB64: string) => {
      const host = document.getElementById('term')!;
      // Register 'Zen Mono SlowNet' (backed by @hanzo/font's ZenMono-Variable.woff2)
      // as an unloaded FontFace in document.fonts BEFORE opening xterm, simulating a
      // slow network @font-face rule on a clean client machine that does not have
      // Zen Mono pre-installed in OS system fonts.
      const face = new FontFace(
        'Zen Mono SlowNet',
        `url(data:font/woff2;base64,${fontB64}) format('woff2')`,
        { weight: '100 900', display: 'swap' }
      );
      document.fonts.add(face);

      const initialStatus = face.status; // 'unloaded'
      const initialFontCheck = document.fonts.check("16px 'Zen Mono SlowNet'"); // false while unloaded

      const term = new (window as unknown as { Terminal: new (opts: Record<string, unknown>) => {
        open: (el: HTMLElement) => void;
        loadAddon: (a: unknown) => void;
        clearTextureAtlas: () => void;
        cols: number;
        rows: number;
        options: { fontFamily: string };
        _core: {
          _charSizeService: { measure: () => void; width: number; height: number };
          _renderService: { dimensions: { css: { cell: { width: number; height: number } } } };
        };
      } }).Terminal({
        fontSize: 16,
        fontFamily: "'Zen Mono SlowNet', serif",
      });
      const fit = new (window as unknown as { FitAddon: { FitAddon: new () => { fit: () => void } } }).FitAddon.FitAddon();
      term.loadAddon(fit);
      term.open(host);
      fit.fit();

      let atlasClearedCount = 0;
      const origClear = term.clearTextureAtlas.bind(term);
      term.clearTextureAtlas = () => {
        atlasClearedCount += 1;
        origClear();
      };

      const initialCharWidth = term._core._charSizeService.width;
      const initialCellWidth = term._core._renderService.dimensions.css.cell.width;
      const initialCols = term.cols;

      // Simulate 200ms slow network delay before Zen Mono finishes downloading
      await new Promise((r) => setTimeout(r, 200));

      // Trigger the exact document.fonts.load(...) flow used in
      // sandbox/term/page.html and cli/assets/term/client.js
      if (document.fonts && document.fonts.load) {
        await document.fonts.load("16px 'Zen Mono SlowNet'");
        term.clearTextureAtlas();
        term._core._charSizeService.measure();
        fit.fit();
      }

      const afterStatus = face.status; // 'loaded'
      const afterFontCheck = document.fonts.check("16px 'Zen Mono SlowNet'");
      const afterCharWidth = term._core._charSizeService.width;
      const afterCellWidth = term._core._renderService.dimensions.css.cell.width;
      const afterCols = term.cols;

      return {
        initialStatus,
        afterStatus,
        initialFontCheck,
        afterFontCheck,
        atlasClearedCount,
        initialCharWidth,
        afterCharWidth,
        initialCellWidth,
        afterCellWidth,
        initialCols,
        afterCols,
      };
    }, zenMonoB64);

    expect(result.initialStatus).toBe('unloaded');
    expect(result.initialFontCheck).toBe(false);
    expect(result.afterStatus).toBe('loaded');
    expect(result.afterFontCheck).toBe(true);
    expect(result.atlasClearedCount).toBe(1);
    expect(result.afterCharWidth).toBeGreaterThan(0);
    expect(result.afterCellWidth).toBeGreaterThan(0);
    expect(result.afterCharWidth).not.toBe(result.initialCharWidth);
  });
});
