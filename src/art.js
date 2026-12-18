// Original illustrated artwork for TarmacHold. All SVGs are hand-built here —
// no stock assets. The Lagos waterfront scene is a layered travel-poster style
// illustration: golden sun, wispy clouds, the cable-stayed Lekki bridge,
// silhouetted skyline with warm window lights and lagoon reflections.

export function wingMark(size = 30) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 48 48" fill="none" aria-hidden="true">
    <path d="M6 34 L24 8 L42 34 L33 34 L24 20 L15 34 Z" fill="#FFD466"/>
    <path d="M24 8 L42 34 L36 34 L24 16 Z" fill="#E8AE3E"/>
    <path d="M10 40 L38 40" stroke="#FFD466" stroke-width="3" stroke-linecap="round"/>
  </svg>`;
}

export function planeIcon() {
  // top-view silhouette pointing right, wings swept back
  return `<svg width="30" height="30" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M22.6 12 L15 10.7 L9.6 4.6 L7.4 4.6 L10.6 10.9 L5.4 11.3 L3.1 8.7 L4.3 12 L3.1 15.3 L5.4 12.7 L10.6 13.1 L7.4 19.4 L9.6 19.4 L15 13.3 Z" fill="#FCFAF7" stroke="#223B89" stroke-width="0.7" stroke-linejoin="round"/>
  </svg>`;
}

// fan cables from pylon tops down to the bridge deck
function cables(px, topY, deckY, anchors) {
  return anchors.map(ax => `<line x1="${px}" y1="${topY}" x2="${ax}" y2="${deckY}"/>`).join('');
}

// Layered Lagos lagoon waterfront, travel-poster style. viewBox 560x300.
export function lagosScene({ viewBox = '0 0 560 300', par = 'xMidYMax slice' } = {}) {
  const windows = (x, y, cols, rows, w = 4, h = 5, gx = 8, gy = 9) => {
    let out = '';
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const on = ((r * 7 + c * 13 + x) % 10) / 10 < 0.55;
        out += `<rect x="${x + c * gx}" y="${y + r * gy}" width="${w}" height="${h}" fill="${on ? '#FFC978' : '#2A3F7A'}" opacity="${on ? 0.95 : 0.5}"/>`;
      }
    }
    return out;
  };
  return `<svg class="scene" viewBox="${viewBox}" preserveAspectRatio="${par}" aria-hidden="true">
    <defs>
      <linearGradient id="sky" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#3B5BB5" stop-opacity="0"/><stop offset="0.3" stop-color="#4B63B8"/><stop offset="0.62" stop-color="#7E8CC8"/><stop offset="1" stop-color="#F2A765"/>
      </linearGradient>
      <linearGradient id="water" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#E89A5B"/><stop offset="0.35" stop-color="#8E6A8F"/><stop offset="1" stop-color="#22356E"/>
      </linearGradient>
      <linearGradient id="sun" x1="0" y1="0" x2="0" y2="1">
        <stop offset="0" stop-color="#FFE9A8"/><stop offset="1" stop-color="#FFB84D"/>
      </linearGradient>
      <radialGradient id="sunGlow" cx="0.5" cy="0.5" r="0.5">
        <stop offset="0" stop-color="#FFD98C" stop-opacity="0.85"/><stop offset="1" stop-color="#FFD98C" stop-opacity="0"/>
      </radialGradient>
    </defs>

    <rect width="560" height="300" fill="url(#sky)"/>
    <circle cx="395" cy="168" r="95" fill="url(#sunGlow)"/>
    <circle cx="395" cy="168" r="52" fill="url(#sun)"/>

    <!-- high light streaks -->
    <g stroke="#C9D6F5" stroke-width="1.6" stroke-linecap="round" opacity="0.4">
      <line x1="60" y1="30" x2="150" y2="26"/>
      <line x1="300" y1="22" x2="380" y2="19"/>
      <line x1="430" y1="42" x2="520" y2="38"/>
    </g>
    <!-- wispy peach / ivory clouds -->
    <g class="clouds" opacity="0.9">
      <path d="M40 78 q30 -14 62 -4 q26 -12 52 2 q20 10 -6 16 q-70 10 -112 -2 q-10 -7 4 -12 Z" fill="#F7D9C4" opacity="0.85"/>
      <path d="M250 48 q24 -12 50 -4 q22 -10 44 2 q16 8 -6 13 q-58 9 -92 -1 q-9 -6 4 -10 Z" fill="#FBEBDC" opacity="0.8"/>
      <path d="M420 96 q26 -10 54 -2 q18 -8 38 3 q12 8 -8 12 q-56 8 -88 0 q-8 -6 2 -13 Z" fill="#F7D9C4" opacity="0.7"/>
      <path d="M120 118 q18 -8 38 -2 q14 -7 30 2 q10 7 -6 10 q-46 7 -66 0 q-6 -5 4 -10 Z" fill="#FBEBDC" opacity="0.55"/>
    </g>

    <!-- distant skyline silhouette -->
    <g fill="#2C4385">
      <rect x="8" y="152" width="26" height="68"/>
      <rect x="40" y="166" width="20" height="54"/>
      <rect x="66" y="140" width="30" height="80"/>
      <rect x="102" y="158" width="22" height="62"/>
      <rect x="130" y="148" width="18" height="72"/>
      <rect x="470" y="150" width="26" height="70"/>
      <rect x="502" y="164" width="20" height="56"/>
      <rect x="528" y="144" width="26" height="76"/>
    </g>
    <g>${windows(14, 158, 2, 6)}${windows(72, 147, 3, 7)}${windows(476, 156, 2, 6)}${windows(533, 150, 2, 6)}</g>

    <!-- mid skyline, warmer -->
    <g fill="#22376E">
      <rect x="150" y="132" width="34" height="88"/>
      <rect x="190" y="152" width="24" height="68"/>
      <rect x="428" y="138" width="30" height="82"/>
    </g>
    <g>${windows(156, 140, 3, 8)}${windows(434, 146, 3, 7)}</g>

    <!-- Lekki-style cable-stayed bridge, highlighted pylons + cables -->
    <g class="bridge">
      <rect x="216" y="206" width="216" height="6" fill="#1B2C5C"/>
      <g stroke="#1B2C5C" stroke-width="5" stroke-linecap="round">
        <line x1="262" y1="206" x2="262" y2="108"/>
        <line x1="386" y1="206" x2="386" y2="108"/>
      </g>
      <g stroke="#FFD98C" stroke-width="1.5" opacity="0.95">
        ${cables(262, 110, 206, [224, 232, 240, 248])}
        ${cables(262, 110, 206, [276, 292, 308, 322])}
        ${cables(386, 110, 206, [330, 346, 362, 376])}
        ${cables(386, 110, 206, [396, 406, 416, 426])}
      </g>
      <circle cx="262" cy="106" r="4" fill="#FFD98C"/>
      <circle cx="386" cy="106" r="4" fill="#FFD98C"/>
      <g fill="#FFCA70">
        <circle cx="236" cy="203" r="1.8"/><circle cx="288" cy="203" r="1.8"/><circle cx="330" cy="203" r="1.8"/><circle cx="366" cy="203" r="1.8"/><circle cx="410" cy="203" r="1.8"/>
      </g>
    </g>

    <!-- lagoon -->
    <rect x="0" y="220" width="560" height="80" fill="url(#water)"/>
    <g opacity="0.55">
      <rect x="380" y="228" width="30" height="3" rx="1.5" fill="#FFD98C"/>
      <rect x="370" y="238" width="52" height="2.6" rx="1.3" fill="#FFC978"/>
      <rect x="384" y="248" width="26" height="2.2" rx="1.1" fill="#F2A765"/>
      <rect x="252" y="232" width="22" height="2.4" rx="1.2" fill="#FFD98C"/>
      <rect x="246" y="242" width="34" height="2" rx="1" fill="#E8AE3E"/>
      <rect x="70" y="236" width="30" height="2" rx="1" fill="#B88CB0"/>
      <rect x="130" y="252" width="44" height="2" rx="1" fill="#B88CB0"/>
      <rect x="460" y="244" width="38" height="2" rx="1" fill="#B88CB0"/>
    </g>
    <g opacity="0.35">
      <rect x="20" y="270" width="90" height="1.6" rx="0.8" fill="#7E8CC8"/>
      <rect x="150" y="278" width="120" height="1.6" rx="0.8" fill="#7E8CC8"/>
      <rect x="300" y="266" width="70" height="1.6" rx="0.8" fill="#8E6A8F"/>
      <rect x="420" y="282" width="110" height="1.6" rx="0.8" fill="#7E8CC8"/>
      <rect x="60" y="290" width="140" height="1.4" rx="0.7" fill="#5A6AA8"/>
      <rect x="330" y="293" width="150" height="1.4" rx="0.7" fill="#5A6AA8"/>
    </g>
    <g opacity="0.65">
      <rect x="388" y="258" width="16" height="2" rx="1" fill="#FFB84D"/>
      <rect x="256" y="252" width="14" height="1.8" rx="0.9" fill="#FFD98C"/>
    </g>
    <!-- small boat -->
    <g>
      <path d="M96 258 l30 0 l-6 8 l-18 0 Z" fill="#16224A"/>
      <rect x="106" y="250" width="8" height="8" fill="#16224A"/>
      <rect x="108" y="252" width="4" height="3" fill="#FFC978"/>
    </g>
  </svg>`;
}

// Illustrated cafe pack: coffee cup + pastry on a napkin.
export function cafePack(size = 92) {
  return `<svg width="${size}" height="${size}" viewBox="0 0 120 120" fill="none" aria-hidden="true">
    <ellipse cx="60" cy="106" rx="46" ry="8" fill="#E9DFD0"/>
    <!-- coffee cup -->
    <g>
      <path d="M28 46 h44 l-5 52 a6 6 0 0 1 -6 5 h-22 a6 6 0 0 1 -6 -5 Z" fill="#F8F2E7"/>
      <path d="M30 58 h40 l-1.6 16 h-36.8 Z" fill="#C9704B"/>
      <path d="M30 58 h40 l-0.5 5 h-39 Z" fill="#A8532F"/>
      <rect x="26" y="40" width="48" height="8" rx="4" fill="#3557B7"/>
      <rect x="40" y="32" width="20" height="9" rx="4.5" fill="#223B89"/>
      <path d="M48 24 q3 -5 0 -9 M56 26 q3 -5 0 -9" stroke="#C9BBA6" stroke-width="2.4" stroke-linecap="round" fill="none"/>
    </g>
    <!-- pastry, puff-puff style -->
    <g>
      <circle cx="88" cy="88" r="17" fill="#E8A34E"/>
      <circle cx="88" cy="88" r="17" fill="none" stroke="#C97F2E" stroke-width="2"/>
      <path d="M76 84 q12 -10 24 0 M76 93 q12 8 24 0" stroke="#C97F2E" stroke-width="2" fill="none" stroke-linecap="round"/>
      <circle cx="82" cy="82" r="1.6" fill="#8A5420"/><circle cx="94" cy="80" r="1.6" fill="#8A5420"/><circle cx="90" cy="93" r="1.6" fill="#8A5420"/>
    </g>
    <!-- napkin -->
    <g transform="rotate(-8 27 97)">
      <rect x="14" y="88" width="26" height="18" rx="2" fill="#FFFFFF" stroke="#E3D9CA"/>
      <line x1="19" y1="94" x2="35" y2="91" stroke="#E3D9CA"/>
      <line x1="20" y1="99" x2="36" y2="96" stroke="#E3D9CA"/>
    </g>
  </svg>`;
}
