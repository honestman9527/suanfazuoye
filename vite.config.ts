import { defineConfig } from 'vite';
import { viteSingleFile } from 'vite-plugin-singlefile';

export default defineConfig(({ mode }) => {
  const isSingleFile = mode === 'singlefile';
  return {
    base: './',
    plugins: isSingleFile ? [viteSingleFile()] : [],
    build: {
      outDir: isSingleFile ? 'release' : 'dist',
      emptyOutDir: true,
      target: 'es2022',
      sourcemap: false,
      assetsInlineLimit: isSingleFile ? 100_000_000 : 4096,
      rollupOptions: isSingleFile
        ? {}
        : {
            output: {
              manualChunks: {
                three: ['three'],
              },
            },
          },
    },
    server: {
      host: '127.0.0.1',
      port: 5173,
    },
  };
});
