import { readFileSync } from 'node:fs';
import path from 'node:path';
import { parse } from 'yaml';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const appRoot = import.meta.dirname;
const manifest = parse(readFileSync(new URL('./nimi.app.yaml', import.meta.url), 'utf8'));

const desktopBootstrap = {
  appId: manifest.app_id,
  slug: manifest.public_slug,
  displayName: manifest.locales?.en?.display_name ?? 'PDFMathTranslate',
  description: manifest.locales?.en?.summary ?? '',
  surfaceTone: manifest.surface_tone ?? 'auto',
  accessMode: manifest.access_mode === 'guest-preview' ? 'guest-preview' : 'auth-required',
  carrier: 'native',
  aiSlots: (manifest.ai_slots ?? []).map((slot: Record<string, unknown>) => ({
    slotId: slot.slot_id,
    capabilityContract: slot.capability_contract,
    ...(slot.label !== undefined ? { label: slot.label } : {}),
    ...(slot.description !== undefined ? { description: slot.description } : {}),
    ...(slot.required !== undefined ? { required: slot.required } : {}),
    ...(slot.local_only !== undefined ? { localOnly: slot.local_only } : {}),
  })),
};

export function rendererConfig(
  carrier: 'desktop' | 'web',
  nimiPluginOptions?: Parameters<typeof nimiAppVitePlugin>[0],
) {
  const outDir = path.resolve(appRoot, carrier === 'desktop' ? 'dist' : 'dist-web');
  return defineConfig({
    base: './',
    cacheDir: path.resolve(appRoot, '.vite', carrier),
    optimizeDeps: { entries: ['index.html'] },
    define: carrier === 'desktop'
      ? { __PDFMATHTRANSLATE_DESKTOP_BOOTSTRAP__: JSON.stringify(desktopBootstrap) }
      : {},
    plugins: [
      nimiAppVitePlugin({
        root: appRoot,
        ...nimiPluginOptions,
      }),
      // The bootstrap creates the root once; only components participate in Fast Refresh.
      react({ exclude: [/\/node_modules\//, /\/src\/main(?:\.web)?\.tsx$/] }),
      ...(carrier === 'web'
        ? [{
            name: 'pdfmathtranslate-web-entry',
            transformIndexHtml: {
              order: 'pre' as const,
              handler: (html: string) => html.replace('/src/main.tsx', '/src/main.web.tsx'),
            },
          }]
        : []),
    ],
    build: { outDir, emptyOutDir: true },
    server: {
      watch: {
        ignored: [
          '**/.nimi/local/**',
          '**/dist/**',
          '**/dist-electron/**',
          '**/dist-electron-package/**',
          '**/dist-web/**',
          '**/dist-mobile/**',
          '**/android/**/build/**',
          '**/android/app/src/main/assets/public/**',
        ],
      },
    },
    resolve: {
      dedupe: ['react', 'react-dom', 'react/jsx-runtime', 'react/jsx-dev-runtime'],
    },
  });
}

export default rendererConfig('desktop');
