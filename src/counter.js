// Cafe counter scanner — camera + upload QR decoding with lifecycle cleanup.
// Validates the pickup payload shape and the sha256(secret)===hash binding
// locally BEFORE anything is sent. Never logs preimages, never fetches URLs.
import jsQR from 'jsqr';

const HEX = /^0x[0-9a-f]{64}$/;
const MAX_PIXELS = 12_000_000; // bound jsQR work on huge images

async function sha256Hex(secretHex) {
  const bytes = Uint8Array.from(secretHex.slice(2).match(/../g), pair => parseInt(pair, 16));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return '0x' + Array.from(new Uint8Array(digest), b => b.toString(16).padStart(2, '0')).join('');
}

async function validatePayload(raw) {
  let parsed;
  try { parsed = JSON.parse(raw); } catch { throw new Error('That QR is not a TarmacHold pickup code.'); }
  if (!parsed || parsed.v !== 2 || typeof parsed.hash !== 'string' || typeof parsed.secret !== 'string'
      || !HEX.test(parsed.hash) || !HEX.test(parsed.secret)) {
    throw new Error('That QR is not a TarmacHold pickup code.');
  }
  if (await sha256Hex(parsed.secret) !== parsed.hash) {
    throw new Error('This pickup code does not match its fingerprint.');
  }
  return { hash: parsed.hash, secret: parsed.secret };
}

// root: element to render into.
// onScan({hash,secret}) — valid scans only. onAttempt() — every decode attempt
// (even invalid), so the counter can clear a previous outcome banner.
// Returns a cleanup function stopping camera and timers.
export function mountCounter(root, onScan, onAttempt = () => {}) {
  let stream = null;
  let scanTimer = null;
  let token = 0;
  let cameraOn = false;
  let dead = false;

  root.innerHTML = `
    <div class="scan-box">
      <input type="file" id="qr-file" accept="image/*" hidden>
      <div class="scan-actions">
        <button class="btn" data-scan="camera" type="button">Scan with camera</button>
        <button class="btn" data-scan="upload" type="button">Upload QR image</button>
      </div>
      <video id="scan-video" playsinline muted hidden></video>
      <p class="scan-error" role="alert" hidden></p>
    </div>`;

  const video = root.querySelector('#scan-video');
  const errEl = root.querySelector('.scan-error');
  const fileInput = root.querySelector('#qr-file');
  const cameraBtn = root.querySelector('[data-scan="camera"]');

  function showError(msg) {
    errEl.hidden = !msg;
    errEl.textContent = msg || '';
  }

  function labelCamera() {
    cameraBtn.textContent = cameraOn ? 'Stop camera' : 'Scan with camera';
  }

  function stop() {
    token++;
    cameraOn = false;
    if (scanTimer) { clearTimeout(scanTimer); scanTimer = null; }
    if (stream) {
      stream.getTracks().forEach(tr => tr.stop());
      stream = null;
    }
    if (video) { video.hidden = true; video.srcObject = null; }
    labelCamera();
  }

  async function handle(raw) {
    onAttempt(); // any new scan clears the previous outcome, valid or not
    try {
      const payload = await validatePayload(raw);
      showError('');
      await onScan(payload);
    } catch (err) {
      showError(err.message || 'Could not use that code.');
    }
  }

  function scanLoop() {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const tick = async () => {
      if (!cameraOn || !stream || dead) return;
      if (video.readyState === video.HAVE_ENOUGH_DATA) {
        canvas.width = video.videoWidth;
        canvas.height = video.videoHeight;
        ctx.drawImage(video, 0, 0);
        const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
        const code = jsQR(img.data, img.width, img.height);
        if (code?.data) {
          stop();
          await handle(code.data);
          return;
        }
      }
      scanTimer = setTimeout(() => requestAnimationFrame(tick), 220);
    };
    tick();
  }

  async function startCamera() {
    if (cameraOn) { stop(); return; }
    showError('');
    const mine = ++token;
    try {
      const s = await navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment' } });
      if (mine !== token || dead) { s.getTracks().forEach(tr => tr.stop()); return; }
      stream = s;
      cameraOn = true;
      labelCamera();
      video.srcObject = stream;
      video.hidden = false;
      try {
        await video.play();
      } catch {
        stop();
        showError('Camera unavailable — use the image upload instead.');
        return;
      }
      scanLoop();
    } catch {
      if (mine === token) showError('Camera unavailable or permission denied — use the image upload instead.');
    }
  }

  function onUpload(e) {
    stop(); // bumps the token: any older decode in flight is discarded
    const mine = token;
    const file = e.target.files?.[0];
    e.target.value = ''; // the same file can be picked again
    if (!file) return;
    const img = new Image();
    const url = URL.createObjectURL(file);
    const release = () => URL.revokeObjectURL(url);
    img.onload = async () => {
      try {
        let w = img.naturalWidth;
        let h = img.naturalHeight;
        if (w * h > MAX_PIXELS) {
          const scale = Math.sqrt(MAX_PIXELS / (w * h));
          w = Math.max(1, Math.floor(w * scale));
          h = Math.max(1, Math.floor(h * scale));
        }
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        ctx.drawImage(img, 0, 0, w, h);
        const data = ctx.getImageData(0, 0, w, h);
        if (dead || mine !== token) return; // scanner was reset while decoding
        const code = jsQR(data.data, data.width, data.height);
        if (dead || mine !== token) return;
        if (code?.data) await handle(code.data);
        else { onAttempt(); showError('No QR code found in that image.'); }
      } finally {
        release();
      }
    };
    img.onerror = () => {
      release();
      if (!dead && mine === token) { onAttempt(); showError('Could not read that image.'); }
    };
    img.src = url;
  }

  cameraBtn.addEventListener('click', startCamera);
  root.querySelector('[data-scan="upload"]').addEventListener('click', () => fileInput.click());
  fileInput.addEventListener('change', onUpload);
  const onHide = () => stop();
  window.addEventListener('pagehide', onHide);

  return () => {
    dead = true;
    stop();
    window.removeEventListener('pagehide', onHide);
  };
}
