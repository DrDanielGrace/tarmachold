// Pure flight-art portion of the boarding pass — shared by the sponsor/passenger
// walkthrough (main.js) and the live testnet page (live.js). No state, no logic.
import { lagosScene, planeIcon } from './art.js';

export function splitFlap(word, settled = false) {
  const cls = settled ? 'settled' : '';
  return `<div class="splitflap ${cls}" aria-label="${word}">${word.split('').map((ch, i) =>
    `<span style="animation-delay:${i * 70}ms">${ch}</span>`).join('')}</div>`;
}

export function flightHTML(settled = false) {
  const mobile = typeof matchMedia !== 'undefined' && matchMedia('(max-width:760px)').matches;
  return `
      <section class="flight" aria-label="Flight details">
        <div class="flight-top">
          <div><div class="flt-no">CG 218</div><div class="flt-date">18 DEC</div></div>
          ${splitFlap('DELAYED', settled)}
        </div>
        <div class="route">
          <div class="airport-code">LOS</div>
          <div class="route-mid" aria-hidden="true">
            <svg class="route-arc" viewBox="0 0 100 60" preserveAspectRatio="none">
              <path class="dash" d="M 6 54 Q 50 2, 100 46" vector-effect="non-scaling-stroke"/>
            </svg>
            <div class="plane-flight" aria-hidden="true">${planeIcon()}</div>
          </div>
          <div class="airport-code">ABV</div>
        </div>
        <div class="cities"><span>Lagos</span><span>Abuja</span></div>
        <div class="scene-wrap">${lagosScene(mobile ? { viewBox: '0 85 560 204', par: 'none' } : { viewBox: '0 53 560 247', par: 'none' })}</div>
        <div class="flight-meta">
          <span class="dep">Departure&nbsp; <s>14:00</s> <span class="newtime">16:15 WAT</span> <span class="plus">+135 min</span></span>
          <span class="gate">Gate B4</span>
        </div>
      </section>`;
}
