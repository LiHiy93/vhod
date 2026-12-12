// Camera QR scanner. Uses the built-in BarcodeDetector where the browser has
// it (Android Chrome) and falls back to jsQR, served from our own origin.

let jsqrLoading = null;
function loadJsQR() {
  if (window.jsQR) return Promise.resolve();
  if (!jsqrLoading) {
    jsqrLoading = new Promise((resolve, reject) => {
      const s = document.createElement("script");
      s.src = "/vendor/jsQR.js";
      s.onload = () => (window.jsQR && (typeof window.jsQR === "function" || typeof window.jsQR.default === "function") ? resolve() : reject(new Error("jsqr-missing")));
      s.onerror = () => reject(new Error("jsqr-missing"));
      document.head.append(s);
    });
  }
  return jsqrLoading;
}

async function nativeDetector() {
  try {
    if (!("BarcodeDetector" in window)) return null;
    const formats = await window.BarcodeDetector.getSupportedFormats();
    return formats.includes("qr_code") ? new window.BarcodeDetector({ formats: ["qr_code"] }) : null;
  } catch {
    return null;
  }
}

export function createScanner(video, onCode) {
  let stream = null;
  let running = false;
  let timer = 0;
  let detector = null;
  let ready = null;
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  const prepare = () => {
    if (!ready) {
      ready = (async () => {
        detector = await nativeDetector();
        if (!detector) await loadJsQR();
      })();
    }
    return ready;
  };

  async function readFrame() {
    if (detector) {
      const codes = await detector.detect(video);
      return codes.length ? codes[0].rawValue : null;
    }
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    if (!vw || !vh) return null;
    const side = Math.min(vw, vh);
    const size = Math.min(side, 560);
    canvas.width = size;
    canvas.height = size;
    ctx.drawImage(video, (vw - side) / 2, (vh - side) / 2, side, side, 0, 0, size, size);
    const img = ctx.getImageData(0, 0, size, size);
    const decode = typeof window.jsQR === "function" ? window.jsQR : window.jsQR.default;
    const found = decode(img.data, size, size, { inversionAttempts: "dontInvert" });
    return found ? found.data : null;
  }

  async function loop() {
    if (!running) return;
    try {
      if (video.readyState >= 2) {
        const text = await readFrame();
        if (text && running) onCode(text);
      }
    } catch {}
    if (running) timer = setTimeout(loop, detector ? 50 : 80);
  }

  async function start() {
    if (running) return;
    await prepare();
    stream = await navigator.mediaDevices.getUserMedia({
      audio: false,
      video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
    });
    video.srcObject = stream;
    video.muted = true;
    video.setAttribute("playsinline", "");
    await video.play().catch(() => {});
    running = true;
    loop();
  }

  function stop() {
    running = false;
    clearTimeout(timer);
    if (stream) stream.getTracks().forEach((t) => t.stop());
    stream = null;
    video.srcObject = null;
  }

  return {
    start,
    stop,
    prepare,
    get running() {
      return running;
    },
  };
}

export function cameraErrorText(err) {
  const name = err && err.name;
  if (name === "NotAllowedError" || name === "SecurityError") return "Нет доступа к камере. Разреши его для этого сайта в настройках браузера.";
  if (name === "NotFoundError" || name === "OverconstrainedError") return "Камера не найдена.";
  if (name === "NotReadableError") return "Камера занята другим приложением.";
  if (err && err.message === "jsqr-missing") return "Не загрузился распознаватель QR. Обнови страницу.";
  if (!navigator.mediaDevices) return "Браузер не даёт доступ к камере. Открой сайт по https.";
  return "Не получилось включить камеру.";
}
