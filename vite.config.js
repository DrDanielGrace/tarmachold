import {defineConfig} from 'vite';
// Production is served by server.mjs (npm start). In dev, Vite proxies the API
// to that same node server — run `npm start` alongside `npm run dev`.
const target = `http://127.0.0.1:${process.env.TH_PORT || 4180}`;
export default defineConfig({
  base:'/tarmachold/',
  server:{proxy:{'/tarmachold/api':{target,changeOrigin:false}}},
});
