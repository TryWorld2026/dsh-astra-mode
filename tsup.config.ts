import { defineConfig } from 'tsup';

const PACKAGE_ID = 'dsh-astra-mode';

export default defineConfig([
  {
    entry: { index: 'src/index.ts' },
    format: ['esm'],
    dts: true,
    sourcemap: true,
    clean: true,
    target: 'node20',
    platform: 'node',
    external: [/^@deepseek-ai\/.*/, 'react', 'react-dom'],
  },
  {
    entry: { 'client/index': 'src/client/index.tsx' },
    format: ['cjs'],
    outExtension: () => ({ js: '.js' }),
    dts: true,
    sourcemap: true,
    clean: false,
    target: 'es2022',
    platform: 'browser',
    external: [/^@deepseek-ai\/.*/, 'react', 'react-dom', 'react/jsx-runtime'],
    banner: {
      js: `window.__ModuleLoader__.load({id:${JSON.stringify(PACKAGE_ID)},factory:function(require){var module={exports:{}};var exports=module.exports;`,
    },
    footer: {
      js: `return module.exports;},meta:function(){return {};}});`,
    },
  },
]);
