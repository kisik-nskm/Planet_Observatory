import { defineConfig } from 'vite';

// satellite.js の WASM 版は使わない。含めると、使わない約1MBのファイルが配信される。
export default defineConfig({
  plugins: [{
    name: 'no-satellite-wasm', enforce: 'pre',
    resolveId: (id, from) => (id === './wasm/index.js' && from?.includes('satellite.js') ? '\0no-wasm' : null),
    load: (id) => (id === '\0no-wasm' ? 'export {}' : null),
  }],
});
