import path from 'node:path';
import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { nimiAppVitePlugin } from '@nimiplatform/app-tools/vite';

const appRoot = import.meta.dirname;

export function rendererConfig(
  carrier: 'desktop' | 'web',
  nimiPluginOptions?: Parameters<typeof nimiAppVitePlugin>[0],
) {
  const outDir = path.resolve(appRoot, carrier === 'desktop' ? 'dist' : 'dist-web');
  return defineConfig({
    base: './',
    cacheDir: path.resolve(appRoot, '.vite', carrier),
    // The dependency scan runs before the Web entry transform.
    optimizeDeps: { entries: [carrier === 'web' ? 'src/main.web.tsx' : 'src/main.tsx'] },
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
