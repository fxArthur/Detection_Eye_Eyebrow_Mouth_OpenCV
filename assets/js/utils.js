// utils.js
window.$ = (sel) => document.querySelector(sel);
window.$$ = (sel) => [...document.querySelectorAll(sel)];

function createFileFromUrl(cv, url, path) {
  return fetch(url).then(r => {
    if (!r.ok) throw new Error('No se pudo descargar: ' + url);
    return r.arrayBuffer();
  }).then(buffer => {
    const data = new Uint8Array(buffer);
    cv.FS_createDataFile('/', path, data, true, false, false);
    return path;
  });
}

function drawRect(ctx, r, color='lime', lw=2) {
  ctx.strokeStyle = color;
  ctx.lineWidth = lw;
  ctx.strokeRect(r.x, r.y, r.width, r.height);
}

function clamp(v, min, max){ return Math.min(max, Math.max(min, v)); }

export { createFileFromUrl, drawRect, clamp };
