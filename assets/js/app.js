// app.js (ES Module) — optimizado + cara alargada + cejas mejoradas + nuevos defaults
import { createFileFromUrl, drawRect, clamp } from "./utils.js";

let video, canvas, ctx;
let stream = null;
let cap = null;
let faceCascade = null,
  eyeCascade = null,
  mouthCascade = null;
let src = null,
  gray = null,
  grayFace = null,
  graySmall = null;
let running = false;
let rafId = 0;

let fpsEl;
let blinkCount = 0,
  mouthCount = 0,
  browCount = 0;
let blinkState = "open",
  blinkFramesClosed = 0;
let mouthState = "closed";
let browBaseline = null;
let lastBlinkAt = 0,
  lastMouthAt = 0,
  lastBrowAt = 0;

const ui = {};
let frameIdx = 0;
let lastFace = null;
let lastEyesDetected = false; // memoria reciente de ojos

// ===== Parámetros =====
const CONFIG = {
  requestedWidth: 960,
  requestedHeight: 540,
  processingScale: 0.5,
  detectEvery: 3,
  eyesMouthEvery: 2,

  faceScaleFactor: 1.2,
  faceMinNeighbors: 4,
  minFaceSize: 90,

  blinkCooldownMs: 250,
  mouthCooldownMs: 300,
  browCooldownMs: 400,
  browFramesNeeded: 2,

  // Dibujo rostro (solo visual)
  faceDrawWidenRatio: -0.15,
  faceDrawHeightScale: 1.15,

  // Cejas (ROI)
  browBandHeightRatio: 0.1,
  browWidthRatio: 0.65,
  browYOffsetRatio: 0.15,

  // Cejas (métrica)
  browMinEdge: 8.0, // energía mínima de bordes en la banda (ajusta 6–12)
};

// Modelos Haar
const modelUrls = {
  face: "https://raw.githubusercontent.com/opencv/opencv/master/data/haarcascades/haarcascade_frontalface_default.xml",
  eyes: "https://raw.githubusercontent.com/opencv/opencv/master/data/haarcascades/haarcascade_eye_tree_eyeglasses.xml",
  mouth:
    "https://raw.githubusercontent.com/opencv/opencv/master/data/haarcascades/haarcascade_smile.xml",
};

function rectContains(A, B, margin = 0) {
  return (
    B.x >= A.x + margin &&
    B.y >= A.y + margin &&
    B.x + B.width <= A.x + A.width - margin &&
    B.y + B.height <= A.y + A.height - margin
  );
}

// Intersección de dos rectángulos (para dibujar recortado si hace falta)
function intersectRect(A, B) {
  const x1 = Math.max(A.x, B.x),
    y1 = Math.max(A.y, B.y);
  const x2 = Math.min(A.x + A.width, B.x + B.width);
  const y2 = Math.min(A.y + A.height, B.y + B.height);
  if (x2 <= x1 || y2 <= y1) return null;
  return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
}

// ===== Helpers =====
function waitForVideoDims(video, timeoutMs = 4000) {
  return new Promise((resolve) => {
    if (video.videoWidth > 0 && video.videoHeight > 0) return resolve();
    let done = false;
    const check = () => {
      if (!done && video.videoWidth > 0 && video.videoHeight > 0) {
        done = true;
        cleanup();
        resolve();
      }
    };
    const onLoadedMeta = () => check();
    const onResize = () => check();
    const iv = setInterval(check, 50);
    const to = setTimeout(() => {
      if (!done) {
        done = true;
        cleanup();
        resolve();
      }
    }, timeoutMs);
    function cleanup() {
      clearInterval(iv);
      clearTimeout(to);
      video.removeEventListener("loadedmetadata", onLoadedMeta);
      video.removeEventListener("resize", onResize);
    }
    video.addEventListener("loadedmetadata", onLoadedMeta);
    video.addEventListener("resize", onResize);
  });
}
function syncVideoSize() {
  const vw = video?.videoWidth || 640,
    vh = video?.videoHeight || 480;
  if (video.width !== vw) video.width = vw;
  if (video.height !== vh) video.height = vh;
}

// Rect seguro dentro de límites
function safeRect(x, y, w, h, maxW, maxH) {
  x = Math.max(0, Math.min(Math.trunc(x), Math.max(0, maxW - 1)));
  y = Math.max(0, Math.min(Math.trunc(y), Math.max(0, maxH - 1)));
  w = Math.max(1, Math.min(Math.trunc(w), Math.max(1, maxW - x)));
  h = Math.max(1, Math.min(Math.trunc(h), Math.max(1, maxH - y)));
  return { x, y, width: w, height: h };
}
function expandRect(r, wScale, hScale, maxW, maxH) {
  const cx = r.x + r.width / 2,
    cy = r.y + r.height / 2;
  const newW = Math.max(1, Math.round(r.width * wScale));
  const newH = Math.max(1, Math.round(r.height * hScale));
  return safeRect(
    Math.round(cx - newW / 2),
    Math.round(cy - newH / 2),
    newW,
    newH,
    maxW,
    maxH
  );
}
function upscaleRect(r, invScale, maxW, maxH) {
  return safeRect(
    r.x * invScale,
    r.y * invScale,
    r.width * invScale,
    r.height * invScale,
    maxW,
    maxH
  );
}
function rectArea(r) {
  return r.width * r.height;
}
function nowMs() {
  return performance.now();
}

// ===== Init OpenCV =====
window.onOpenCvReady = async () => {
  document.getElementById("year").textContent = new Date().getFullYear();

  video = document.getElementById("video");
  canvas = document.getElementById("canvas");
  ctx = canvas.getContext("2d", { willReadFrequently: true });
  fpsEl = document.getElementById("fps");

  // UI
  ui.facesCount = document.getElementById("facesCount");
  ui.eyesDetected = document.getElementById("eyesDetected");
  ui.mouthDetected = document.getElementById("mouthDetected");
  ui.blinkCount = document.getElementById("blinkCount");
  ui.mouthCount = document.getElementById("mouthCount");
  ui.browCount = document.getElementById("browCount");
  ui.cameraSelect = document.getElementById("cameraSelect");
  ui.btnStart = document.getElementById("btnStart");
  ui.btnStop = document.getElementById("btnStop");
  ui.btnCalibrate = document.getElementById("btnCalibrate");
  ui.btnReset = document.getElementById("btnReset");
  ui.blinkFrames = document.getElementById("blinkFrames");
  ui.mouthThresh = document.getElementById("mouthThresh");
  ui.browDelta = document.getElementById("browDelta");

  await listCameras();

  ui.btnStart.addEventListener("click", start);
  ui.btnStop.addEventListener("click", stop);
  ui.btnCalibrate.addEventListener("click", () => {
    browBaseline = null;
    browAboveFrames = 0;
  });
  ui.btnReset.addEventListener("click", resetCounters);

  await loadModels();

  window.addEventListener("resize", resizeCanvas);
  resizeCanvas();
  setupAccordionNav();
};

async function listCameras() {
  const devices = await navigator.mediaDevices.enumerateDevices();
  const cams = devices.filter((d) => d.kind === "videoinput");
  ui.cameraSelect.innerHTML = "";
  cams.forEach((c, i) => {
    const opt = document.createElement("option");
    opt.value = c.deviceId;
    opt.textContent = c.label || "Cámara " + (i + 1);
    ui.cameraSelect.appendChild(opt);
  });
}

async function start() {
  if (running) return;
  const devId = ui.cameraSelect.value || undefined;

  stream = await navigator.mediaDevices.getUserMedia({
    video: {
      deviceId: devId ? { exact: devId } : undefined,
      width: { ideal: CONFIG.requestedWidth },
      height: { ideal: CONFIG.requestedHeight },
    },
    audio: false,
  });
  video.srcObject = stream;

  await waitForVideoDims(video);
  await video.play();

  syncVideoSize();

  cap = new cv.VideoCapture(video);
  initMats(true);

  const [track] = stream.getVideoTracks();
  if (track && !track._patched) {
    track._patched = true;
    track.onunmute = () => {
      syncVideoSize();
      initMats(true);
    };
  }

  running = true;
  frameIdx = 0;
  rafId = requestAnimationFrame(processLoop);
}

function stop() {
  running = false;
  if (rafId) {
    cancelAnimationFrame(rafId);
    rafId = 0;
  }
  if (stream) {
    stream.getTracks().forEach((t) => t.stop());
    stream = null;
  }
}

function initMats(recreate = false) {
  if (recreate) {
    try {
      src && src.delete();
    } catch (e) {}
    try {
      gray && gray.delete();
    } catch (e) {}
    try {
      grayFace && grayFace.delete();
    } catch (e) {}
    try {
      graySmall && graySmall.delete();
    } catch (e) {}
  }
  const w = video?.width || 640,
    h = video?.height || 480;
  src = new cv.Mat(h, w, cv.CV_8UC4);
  gray = new cv.Mat(h, w, cv.CV_8UC1);
  grayFace = new cv.Mat();
  graySmall = new cv.Mat();
}

async function loadModels() {
  await createFileFromUrl(
    cv,
    modelUrls.face,
    "haarcascade_frontalface_default.xml"
  );
  await createFileFromUrl(cv, modelUrls.eyes, "haarcascade_eyes.xml");
  await createFileFromUrl(cv, modelUrls.mouth, "haarcascade_smile.xml");

  faceCascade = new cv.CascadeClassifier();
  eyeCascade = new cv.CascadeClassifier();
  mouthCascade = new cv.CascadeClassifier();

  if (!faceCascade.load("haarcascade_frontalface_default.xml"))
    alert("No se pudo cargar el clasificador de rostro");
  if (!eyeCascade.load("haarcascade_eyes.xml"))
    alert("No se pudo cargar el clasificador de ojos");
  if (!mouthCascade.load("haarcascade_smile.xml"))
    alert("No se pudo cargar el clasificador de boca (smile)");
}

function resizeCanvas() {
  const r = video.getBoundingClientRect();
  canvas.width = r.width;
  canvas.height = r.height;
}

// ===== Bucle principal =====
let browAboveFrames = 0;

function processLoop() {
  if (!running) return;

  const vw = video.width,
    vh = video.height;
  if (!vw || !vh) {
    syncVideoSize();
    rafId = requestAnimationFrame(processLoop);
    return;
  }
  if (!src || !gray || src.cols !== vw || src.rows !== vh) {
    syncVideoSize();
    initMats(true);
    rafId = requestAnimationFrame(processLoop);
    return;
  }

  const t0 = performance.now();

  try {
    cap.read(src);
  } catch (e) {
    initMats(true);
    rafId = requestAnimationFrame(processLoop);
    return;
  }
  cv.cvtColor(src, gray, cv.COLOR_RGBA2GRAY);
  cv.equalizeHist(gray, gray);

  // Rostro a escala reducida (cada N frames)
  const scale = CONFIG.processingScale,
    invScale = 1 / scale;
  const minFaceSmall = Math.max(30, Math.round(CONFIG.minFaceSize * scale));
  if (frameIdx % CONFIG.detectEvery === 0 || !lastFace) {
    cv.resize(gray, graySmall, new cv.Size(0, 0), scale, scale, cv.INTER_AREA);
    const facesSmall = new cv.RectVector(),
      msize = new cv.Size(0, 0);
    faceCascade.detectMultiScale(
      graySmall,
      facesSmall,
      CONFIG.faceScaleFactor,
      CONFIG.faceMinNeighbors,
      0,
      new cv.Size(minFaceSmall, minFaceSmall),
      msize
    );
    if (facesSmall.size() > 0) {
      let best = facesSmall.get(0),
        bestA = rectArea(best);
      for (let i = 1; i < facesSmall.size(); i++) {
        const r = facesSmall.get(i),
          a = rectArea(r);
        if (a > bestA) {
          best = r;
          bestA = a;
        }
      }
      lastFace = upscaleRect(best, invScale, gray.cols, gray.rows);
    }
    facesSmall.delete();
  }

  let eyesDetected = false,
    mouthDetected = false;

  // Dibujo base
  ctx.clearRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

  if (lastFace) {
    lastFace = safeRect(
      lastFace.x,
      lastFace.y,
      lastFace.width,
      lastFace.height,
      gray.cols,
      gray.rows
    );
    const f = lastFace;

    const scaleX = canvas.width / gray.cols,
      scaleY = canvas.height / gray.rows;

    // === (A) RECTÁNGULO DE CARA MÁS ALARGADO (solo visual) ===
    const faceDraw = expandRect(
      f,
      1 + CONFIG.faceDrawWidenRatio,
      CONFIG.faceDrawHeightScale,
      gray.cols,
      gray.rows
    );
    // Usaremos este como "recuadro del rostro" para permitir/dibujar
    const faceClip = faceDraw;

    // Dibujo del recuadro de rostro (visual)
    drawRect(
      ctx,
      {
        x: faceDraw.x * scaleX,
        y: faceDraw.y * scaleY,
        width: faceDraw.width * scaleX,
        height: faceDraw.height * scaleY,
      },
      "rgba(0,229,168,.9)",
      2
    );

    // ROI rostro para cálculos
    const faceRect = safeRect(
      f.x,
      f.y,
      f.width,
      f.height,
      gray.cols,
      gray.rows
    );
    grayFace = gray.roi(
      new cv.Rect(faceRect.x, faceRect.y, faceRect.width, faceRect.height)
    );
    const gfW = grayFace.cols,
      gfH = grayFace.rows;

    const doEyesMouth = frameIdx % CONFIG.eyesMouthEvery === 0;

    // ---- OJOS ----
    if (doEyesMouth) {
      const eyes = new cv.RectVector();
      eyeCascade.detectMultiScale(
        grayFace,
        eyes,
        1.15,
        5,
        0,
        new cv.Size(0, 0),
        new cv.Size(0, 0)
      );

      let anyEyeInside = false;
      for (let j = 0; j < eyes.size(); j++) {
        const e = eyes.get(j);
        // Rect global del ojo
        const eyeGlobal = {
          x: f.x + e.x,
          y: f.y + e.y,
          width: e.width,
          height: e.height,
        };
        // Solo contamos/dibujamos si está COMPLETAMENTE dentro del recuadro del rostro
        if (!rectContains(faceClip, eyeGlobal, 1)) continue;

        anyEyeInside = true;
        drawRect(
          ctx,
          {
            x: eyeGlobal.x * scaleX,
            y: eyeGlobal.y * scaleY,
            width: eyeGlobal.width * scaleX,
            height: eyeGlobal.height * scaleY,
          },
          "deepskyblue",
          1.2
        );
      }
      eyesDetected = anyEyeInside;
      eyes.delete();

      // memoria reciente (si quieres mantenerla)
      lastEyesDetected = eyesDetected || lastEyesDetected;
      if (!eyesDetected && lastEyesDetected) lastEyesDetected = true;
    }

    // ---- BOCA (ROI centrado + preproc + Haar + DENTRO del recuadro) ----
    if (doEyesMouth) {
      // ROI más específico: centrado y más abajo
      const mouthY = Math.round(gfH * 0.62);
      const mouthH = Math.round(gfH * 0.34);
      const mouthW = Math.max(1, Math.round(gfW * 0.78));
      const mouthX = Math.round((gfW - mouthW) / 2);
      const mouthRect = safeRect(mouthX, mouthY, mouthW, mouthH, gfW, gfH);

      const mouthROI = grayFace.roi(
        new cv.Rect(mouthRect.x, mouthRect.y, mouthRect.width, mouthRect.height)
      );

      // Preprocesamiento: equalize + blur
      const mouthEq = new cv.Mat();
      cv.equalizeHist(mouthROI, mouthEq);
      cv.GaussianBlur(
        mouthEq,
        mouthEq,
        new cv.Size(3, 3),
        0,
        0,
        cv.BORDER_DEFAULT
      );

      // Haar con parámetros más finos y tamaño mínimo relativo
      const mouths = new cv.RectVector();
      const minW = Math.max(16, Math.round(f.width * 0.18));
      const minH = Math.max(10, Math.round(f.height * 0.1));
      mouthCascade.detectMultiScale(
        mouthEq,
        mouths,
        1.08,
        12,
        0,
        new cv.Size(minW, minH),
        new cv.Size(0, 0)
      );

      let ratio = null;
      if (mouths.size() > 0) {
        // Toma la detección más grande
        let m = mouths.get(0),
          bestA = m.width * m.height;
        for (let i = 1; i < mouths.size(); i++) {
          const r = mouths.get(i),
            a = r.width * r.height;
          if (a > bestA) {
            m = r;
            bestA = a;
          }
        }

        // Rect global de la boca detectada
        const mouthGlobal = {
          x: f.x + mouthRect.x + m.x,
          y: f.y + mouthRect.y + m.y,
          width: m.width,
          height: m.height,
        };

        // ✅ Solo si entra COMPLETO en el recuadro del rostro visual
        if (rectContains(faceClip, mouthGlobal, 1)) {
          ratio = m.height / f.height;
          mouthDetected = true;
          drawRect(
            ctx,
            {
              x: mouthGlobal.x * scaleX,
              y: mouthGlobal.y * scaleY,
              width: mouthGlobal.width * scaleX,
              height: mouthGlobal.height * scaleY,
            },
            "orange",
            1.2
          );
        }
      }

      // Actualiza lógica de boca (si no hubo ratio o quedó fuera, pasa null)
      handleMouth(ratio);

      // Limpieza
      mouths.delete();
      mouthEq.delete();
      mouthROI.delete();
    }

    // ---- CEJAS (banda más abajo + métrica robusta) ----
    // ---- CEJAS (banda más abajo y más angosta) ----
    const browBandH = Math.max(1, Math.round(gfH * CONFIG.browBandHeightRatio));
    const browYOffset = Math.round(gfH * CONFIG.browYOffsetRatio);

    // limitar ancho y centrar
    const browW = Math.max(1, Math.round(gfW * CONFIG.browWidthRatio));
    const browX = Math.round((gfW - browW) / 2);

    // rect final, seguro dentro del ROI del rostro
    const browRect = safeRect(browX, browYOffset, browW, browBandH, gfW, gfH);

    // ROI para análisis
    const browROI = grayFace.roi(
      new cv.Rect(browRect.x, browRect.y, browRect.width, browRect.height)
    );
    const browMean = cv.mean(browROI)[0];

    // Región de mejillas (para normalizar iluminación): justo debajo de ojos
    const cheekY = Math.round(gfH * 0.35),
      cheekH = Math.round(gfH * 0.15);
    const cheekRect = safeRect(0, cheekY, gfW, cheekH, gfW, gfH);
    const cheekROI = grayFace.roi(
      new cv.Rect(cheekRect.x, cheekRect.y, cheekRect.width, cheekRect.height)
    );
    const cheekMean = cv.mean(cheekROI)[0];

    // Energía de bordes verticales en cejas (arrugas/surcos)
    const sobel16 = new cv.Mat(),
      sobel = new cv.Mat();
    cv.Sobel(browROI, sobel16, cv.CV_16S, 0, 1, 3, 1, 0, cv.BORDER_DEFAULT);
    cv.convertScaleAbs(sobel16, sobel);
    const edgeMean = cv.mean(sobel)[0];

    // Normalización por iluminación
    const browNorm = browMean / Math.max(1, cheekMean);

    drawRect(
      ctx,
      {
        x: (f.x + browRect.x) * scaleX,
        y: (f.y + browRect.y) * scaleY,
        width: browRect.width * scaleX,
        height: browRect.height * scaleY,
      },
      "yellow",
      1
    );

    handleBrows(browNorm, edgeMean, lastEyesDetected);

    // limpieza
    browROI.delete();
    cheekROI.delete();
    sobel16.delete();
    sobel.delete();
    grayFace.delete();
  } else {
    handleBlink(true);
  }

  // UI
  ui.facesCount.textContent = lastFace ? 1 : 0;
  ui.eyesDetected.textContent = lastFace ? (eyesDetected ? "Sí" : "No") : "—";
  ui.mouthDetected.textContent = lastFace ? (mouthDetected ? "Sí" : "No") : "—";
  if (lastFace) handleBlink(eyesDetected);

  const fps = (1000 / (performance.now() - t0)) | 0;
  fpsEl.textContent = fps;

  frameIdx++;
  rafId = requestAnimationFrame(processLoop);
}

// ===== Gestos =====
function handleBlink(eyesDetected) {
  const needClosedFrames = clamp(
    parseInt(ui.blinkFrames.value || "4", 10),
    1,
    10
  ); // default 4
  const t = nowMs();

  if (!eyesDetected) {
    if (blinkState === "open") {
      blinkState = "closing";
      blinkFramesClosed = 1;
    } else if (blinkState === "closing") {
      blinkFramesClosed++;
      const cooldownOk = t - lastBlinkAt >= CONFIG.blinkCooldownMs;
      if (blinkFramesClosed >= needClosedFrames && cooldownOk) {
        blinkState = "closed";
        blinkCount++;
        lastBlinkAt = t;
        ui.blinkCount.textContent = blinkCount;
      }
    }
  } else {
    blinkState = "open";
    blinkFramesClosed = 0;
  }
}

function handleMouth(ratio) {
  const openT = parseFloat(ui.mouthThresh.value || "0.17"); // default 0.17
  const closeT = openT * 0.85; // histeresis
  const t = nowMs();

  if (ratio !== null && ratio > openT) {
    if (mouthState === "closed" && t - lastMouthAt >= CONFIG.mouthCooldownMs) {
      mouthState = "open";
      mouthCount++;
      lastMouthAt = t;
      ui.mouthCount.textContent = mouthCount;
    }
  } else if (ratio !== null && ratio < closeT) {
    mouthState = "closed";
  }
}

browAboveFrames = 0;
function handleBrows(browNorm, edgeMean, eyesRecentlyDetected) {
  // Interpretamos ui.browDelta como porcentaje (19 => 19%):
  const thrPct = parseFloat(ui.browDelta.value || "19") / 100; // 0.19 por defecto
  if (browBaseline === null) {
    browBaseline = browNorm;
    return;
  }

  const delta = browNorm - browBaseline;
  const strongEdge = edgeMean >= CONFIG.browMinEdge;

  // Requiere cejas “arriba” en varios frames + ojos detectados recientemente
  if (delta > thrPct && strongEdge && eyesRecentlyDetected) browAboveFrames++;
  else browAboveFrames = Math.max(0, browAboveFrames - 1);

  const t = nowMs();
  if (
    browAboveFrames >= CONFIG.browFramesNeeded &&
    t - lastBrowAt >= CONFIG.browCooldownMs
  ) {
    browCount++;
    lastBrowAt = t;
    ui.browCount.textContent = browCount;
    browBaseline = browBaseline * 0.7 + browNorm * 0.3; // deriva suave
    browAboveFrames = 0;
  } else {
    browBaseline = browBaseline * 0.98 + browNorm * 0.02; // relajación
  }
}

function resetCounters() {
  // Reinicia contadores visibles
  blinkCount = 0;
  mouthCount = 0;
  browCount = 0;
  ui.blinkCount.textContent = "0";
  ui.mouthCount.textContent = "0";
  ui.browCount.textContent = "0";

  // Limpia estados internos para evitar recuentos “fantasma”
  blinkState = "open";
  blinkFramesClosed = 0;
  mouthState = "closed";
  lastBlinkAt = 0;
  lastMouthAt = 0;
  lastBrowAt = 0;

  // Haptic corto (opcional)
  if (navigator.vibrate) navigator.vibrate(30);
}

// Limpieza
window.addEventListener("beforeunload", () => {
  stop();
  [src, gray, grayFace, graySmall].forEach((m) => {
    try {
      m && m.delete();
    } catch (e) {}
  });
});

// Si OpenCV ya estaba listo antes
if (window.__cvInitPending) {
  try {
    window.onOpenCvReady();
  } catch (e) {
    console.error(e);
  }
  window.__cvInitPending = false;
}

function setupAccordionNav() {
  // Asegura que los tres formen parte del mismo grupo "info"
  const dInstr  = document.querySelector('#instrucciones details');
  const dAbout  = document.querySelector('#acerca details');
  const dConfig = document.getElementById('configDetails') || document.querySelector('#configuracion details');

  if (dInstr)  dInstr.setAttribute('data-accordion', 'info');
  if (dAbout)  dAbout.setAttribute('data-accordion', 'info');
  if (dConfig) dConfig.setAttribute('data-accordion', 'info');

  // Acordeón: solo uno abierto a la vez dentro del grupo "info"
  document.querySelectorAll('details[data-accordion="info"]').forEach(d => {
    d.addEventListener('toggle', () => {
      if (d.open) {
        document.querySelectorAll('details[data-accordion="info"]').forEach(o => {
          if (o !== d) o.open = false;
        });
      }
    });
  });

  // Navbar
  const linkConfig = document.querySelector('a.nav-link[href="#configuracion"]');
  const linkInstr  = document.querySelector('a.nav-link[href="#instrucciones"]');
  const linkAbout  = document.querySelector('a.nav-link[href="#acerca"]');

  if (linkConfig) linkConfig.addEventListener('click', (e) => {
    e.preventDefault();
    openConfigSection();
    setActiveNav('#configuracion');
  });
  if (linkInstr) linkInstr.addEventListener('click', (e) => {
    e.preventDefault();
    openInfoSection('#instrucciones');
    setActiveNav('#instrucciones');
  });
  if (linkAbout) linkAbout.addEventListener('click', (e) => {
    e.preventDefault();
    openInfoSection('#acerca');
    setActiveNav('#acerca');
  });
}

function setActiveNav(hash) {
  document.querySelectorAll('.navbar .nav-link').forEach(a => a.classList.remove('active'));
  const current = document.querySelector(`.navbar .nav-link[href="${hash}"]`);
  if (current) current.classList.add('active');
}

function openInfoSection(id) {
  // Cierra el otro panel del grupo y abre el solicitado
  const targetDetails = document.querySelector(`${id} details[data-accordion="info"]`);
  if (!targetDetails) return;
  document.querySelectorAll('details[data-accordion="info"]').forEach(o => { o.open = (o === targetDetails); });
  document.querySelector(id)?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  targetDetails.querySelector('summary')?.focus();
}

function openConfigSection() {
  // Cierra Instrucciones/Acerca
  document.querySelectorAll('details[data-accordion="info"]').forEach(o => o.open = false);

  // Abre el panel de Configuración
  const d = document.getElementById('configDetails') || document.querySelector('#configuracion details');
  if (d) d.open = true;

  // Scroll al bloque y destello
  const cont = document.querySelector('#configuracion');
  cont?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  if (d) {
    d.classList.remove('flash-focus');
    void d.offsetWidth; // reinicia animación
    d.classList.add('flash-focus');
    d.querySelector('summary')?.focus();
  }
}
