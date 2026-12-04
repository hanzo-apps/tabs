#!/usr/bin/env node
/**
 * Pure esbuild static site builder for @hanzo/tabs (replaces Next.js).
 *
 * 1. Bundles the client router + @hanzo/ui + @hanzo/font + @hanzo/design CSS & fonts
 *    into content-hashed `out/assets/app-[hash].{js,css}`.
 * 2. SSR-renders `/`, `/app/`, and `/auth/callback/` at build time into `out/`.
 */
import * as esbuild from 'esbuild';
import { cpSync, existsSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const ROOT = resolve(import.meta.dirname, '..');
const OUT = join(ROOT, 'out');
const ASSETS = join(OUT, 'assets');
const TMP_SSR = join(OUT, '.ssr-bundle.cjs');

const t0 = performance.now();

rmSync(OUT, { recursive: true, force: true });
mkdirSync(ASSETS, { recursive: true });

if (existsSync(join(ROOT, 'public'))) {
  cpSync(join(ROOT, 'public'), OUT, { recursive: true });
}

const RESOLVE_EXTS: string[] = [
  '.web.tsx',
  '.web.ts',
  '.web.jsx',
  '.web.js',
  '.tsx',
  '.ts',
  '.jsx',
  '.js',
  '.mjs',
  '.json',
];

const LOADERS: Record<string, esbuild.Loader> = {
  '.woff2': 'file',
  '.woff': 'file',
  '.ttf': 'file',
  '.otf': 'file',
  '.svg': 'file',
  '.png': 'file',
  '.jpg': 'file',
  '.webp': 'file',
  '.ico': 'file',
};

const clientEntrySource = `
import React from 'react';
import { createRoot } from 'react-dom/client';
import { Hanzo } from '@hanzo/ui';
import '@hanzo/ui/styles.css';
import '@hanzo/font/css';
import '@hanzo/design/tokens/fonts.css';
import './app/globals.css';
import HomePage from './app/page';
import AppPage from './app/app/page';
import CallbackPage from './app/auth/callback/page';

function Router() {
  const path = window.location.pathname.replace(/\\/+$/, '') || '/';
  const Page = path === '/app' ? AppPage : path === '/auth/callback' ? CallbackPage : HomePage;
  return (
    <Hanzo>
      <Page />
    </Hanzo>
  );
}

const el = document.getElementById('root');
if (el) {
  createRoot(el).render(<Router />);
}
`;

const rnWebShimPlugin: esbuild.Plugin = {
  name: 'rn-web-shim',
  setup(build) {
    build.onResolve({ filter: /^@hanzo\/font\/zen\.css$/ }, () => ({
      path: join(ROOT, 'node_modules/@hanzo/font/dist/zen.css'),
    }));
    build.onResolve({ filter: /^@react-native\/assets-registry\/registry$/ }, (args) => ({
      path: args.path,
      namespace: 'rn-assets-registry',
    }));
    build.onLoad({ filter: /.*/, namespace: 'rn-assets-registry' }, () => ({
      contents: 'export function getAssetByID() { return null; } export function registerAsset() { return 1; }',
      loader: 'js',
    }));
  },
};

const clientResult = await esbuild.build({
  stdin: {
    contents: clientEntrySource,
    resolveDir: ROOT,
    sourcefile: 'client-entry.tsx',
    loader: 'tsx',
  },
  bundle: true,
  minify: true,
  format: 'esm',
  target: ['es2022'],
  outdir: ASSETS,
  entryNames: 'app-[hash]',
  assetNames: '[name]-[hash]',
  publicPath: '/assets/',
  resolveExtensions: RESOLVE_EXTS,
  alias: {
    'react-native': 'react-native-web',
  },
  plugins: [rnWebShimPlugin],
  banner: {
    js: 'globalThis.process ??= { env: { NODE_ENV: "production" } };',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
    '__DEV__': 'false',
  },
  loader: LOADERS,
  metafile: true,
});

let jsBundle = '';
let cssBundle = '';
for (const outPath of Object.keys(clientResult.metafile.outputs)) {
  const rel = '/' + outPath.replace(/^out\//, '');
  if (rel.endsWith('.js') && rel.includes('/app-')) jsBundle = rel;
  if (rel.endsWith('.css') && rel.includes('/app-')) cssBundle = rel;
}

const ssrEntrySource = `
import React from 'react';
import { renderToString } from 'react-dom/server';
import { Hanzo } from '@hanzo/ui';
import { metadata as layoutMeta, viewport } from './app/layout';
import HomePage, { metadata as homeMeta } from './app/page';
import AppPage from './app/app/page';
import CallbackPage from './app/auth/callback/page';

export function renderRoute(route) {
  const Page = route === '/app' ? AppPage : route === '/auth/callback' ? CallbackPage : HomePage;
  const html = renderToString(
    <Hanzo>
      <Page />
    </Hanzo>
  );
  const title = route === '/app'
    ? 'Hanzo Tabs'
    : (homeMeta?.title ?? layoutMeta?.title?.default ?? 'Hanzo Tabs');
  const description = (route === '/' ? homeMeta?.description : layoutMeta?.description) ?? '';
  const themeColor = viewport?.themeColor ?? '#09090b';
  return { html, title, description, themeColor };
}
`;

await esbuild.build({
  stdin: {
    contents: ssrEntrySource,
    resolveDir: ROOT,
    sourcefile: 'ssr-entry.tsx',
    loader: 'tsx',
  },
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: ['node22'],
  outfile: TMP_SSR,
  resolveExtensions: RESOLVE_EXTS,
  alias: {
    'react-native': 'react-native-web',
  },
  plugins: [rnWebShimPlugin],
  banner: {
    js: 'globalThis.process ??= { env: { NODE_ENV: "production" } };',
  },
  define: {
    'process.env.NODE_ENV': '"production"',
    '__DEV__': 'false',
  },
  loader: {
    ...LOADERS,
    '.css': 'empty',
  },
});

interface RenderedRoute {
  html: string;
  title: string;
  description: string;
  themeColor: string;
}

const { renderRoute } = (await import(pathToFileURL(TMP_SSR).href)) as {
  renderRoute: (route: string) => RenderedRoute;
};

function buildDocument({ html, title, description, themeColor }: RenderedRoute): string {
  return `<!DOCTYPE html>
<html lang="en" class="dark" data-theme="dark">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover" />
  <meta name="theme-color" content="${themeColor}" />
  <title>${title}</title>
  <meta name="description" content="${description.replace(/"/g, '&quot;')}" />
  <link rel="icon" href="/favicon.svg" type="image/svg+xml" />
  <link rel="icon" href="/favicon.ico" sizes="48x48" />
  ${cssBundle ? `<link rel="stylesheet" href="${cssBundle}" />` : ''}
</head>
<body>
  <div id="root">${html}</div>
  <script type="module" src="${jsBundle}"></script>
</body>
</html>
`;
}

const ROUTES: Array<{ route: string; files: string[] }> = [
  { route: '/', files: ['index.html'] },
  { route: '/app', files: ['app/index.html', 'app.html'] },
  { route: '/auth/callback', files: ['auth/callback/index.html', 'auth/callback.html'] },
];

for (const { route, files } of ROUTES) {
  const doc = buildDocument(renderRoute(route));
  for (const rel of files) {
    const dest = join(OUT, rel);
    mkdirSync(dirname(dest), { recursive: true });
    writeFileSync(dest, doc);
  }
}

rmSync(TMP_SSR, { force: true });

const elapsed = Math.round(performance.now() - t0);
console.log(`built @hanzo/tabs with esbuild in ${elapsed}ms -> out/ (${jsBundle}, ${cssBundle})`);
process.exit(0);
