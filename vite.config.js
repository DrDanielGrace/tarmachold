import {defineConfig} from 'vite';
// Production is served by server.mjs (npm start). In dev, Vite proxies the API
// to that same node server — run `npm start` alongside `npm run dev`.
// mode=live builds the public passenger-first testnet page (src/live.js) instead
// of the sponsor walkthrough — same HTML shell, different entry and title tag.
const target = `http://127.0.0.1:${process.env.TH_PORT || 4180}`;
const site = 'https://hackathon.creativegrace.tech/tarmachold/';
const title = 'TarmacHold | Flight delayed? Coffee’s covered.';
const description = 'The airline covers your coffee and puff-puff. You decide when the café gets paid. Try it on Fiber testnet without a wallet.';
const image = `${site}flight-delayed.jpg`;
const alt = 'Flight delayed? A plane over Lagos and a coffee cup with the TarmacHold logo.';
const social = [
  ['og:type', 'website'], ['og:site_name', 'TarmacHold'], ['og:url', site],
  ['og:title', title], ['og:description', description], ['og:image', image],
  ['og:image:type', 'image/jpeg'], ['og:image:width', '1200'], ['og:image:height', '630'], ['og:image:alt', alt],
  ['twitter:card', 'summary_large_image'], ['twitter:creator', '@DrDanielGrace'],
  ['twitter:title', title], ['twitter:description', description], ['twitter:image', image], ['twitter:image:alt', alt],
];
function liveHtml(html) {
  return html.replace('/src/main.js','/src/live.js')
    .replace(/<link rel="icon"[^>]*>/, '<link rel="icon" type="image/png" sizes="32x32" href="/favicon-32.png">\n  <link rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png">')
    .replace(/<meta name="description"[^>]*>/, `<meta name="description" content="${description}">`)
    .replace('</head>', social.map(([key, value]) =>
      `  <meta ${key.startsWith('og:') ? 'property' : 'name'}="${key}" content="${value}">`
    ).join('\n') + '\n  <script src="/appearance.js"></script>\n</head>');
}
export default defineConfig(({mode})=>({
  base:'/tarmachold/',
  publicDir:mode==='live'?'public-live':'public',
  server:{proxy:{'/tarmachold/api':{target,changeOrigin:false}}},
  plugins: mode==='live'?[{name:'live-pass',transformIndexHtml:{order:'pre',handler:liveHtml}}]:[],
}));
