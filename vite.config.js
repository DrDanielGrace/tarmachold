import {defineConfig} from 'vite';
// Production is served by server.mjs (npm start). In dev, Vite proxies the API
// to that same node server — run `npm start` alongside `npm run dev`.
// mode=live builds the public passenger-first testnet page (src/live.js) instead
// of the sponsor walkthrough — same HTML shell, different entry and title tag.
const target = `http://127.0.0.1:${process.env.TH_PORT || 4180}`;
export default defineConfig(({mode})=>({
  base:'/tarmachold/',
  publicDir:mode==='live'?'public-live':'public',
  server:{proxy:{'/tarmachold/api':{target,changeOrigin:false}}},
  plugins: mode==='live'?[{name:'live-pass',transformIndexHtml:{order:'pre',handler:html=>html.replace('/src/main.js','/src/live.js').replace('Simulation demo.','Fiber testnet.').replace('</head>', '<script src="/appearance.js"></script>\n</head>')}}]:[],
}));
