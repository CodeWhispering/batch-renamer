import { defineConfig } from 'vite';

// Em desenvolvimento e no preview, /api vai para a API (porta 3021).
const proxy = { '/api': { target: 'http://127.0.0.1:3021', changeOrigin: false } };

export default defineConfig({ server: { proxy }, preview: { proxy } });
