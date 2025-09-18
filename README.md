# OpenCV.js Biometrics (Parpadeo, Cejas, Boca)
App web que usa **solo OpenCV.js** para:
- Contar **parpadeos** (por no-detección temporal de ojos).
- Contar **alzas de cejas** (heurística con banda de frente).
- Contar **bocas abiertas** (relación altura boca / altura rostro).

## Requisitos previos
- Sirve los archivos mediante **HTTPS** o `http://localhost` (por políticas de cámara).
- Conexión a Internet para cargar:
  - `opencv.js` desde CDN oficial.
  - Cascadas Haar (se descargan con `fetch` desde repositorios públicos).
- Navegador moderno con `getUserMedia` habilitado.

## Estructura
```
opencv-biometrics-webapp/
├── index.html
└── assets/
    ├── css/
    │   └── styles.css
    └── js/
        ├── app.js
        └── utils.js
```

## Notas sobre precisión
- Parpadeo: basado en ausencia de ojos durante N frames consecutivos.
- Cejas: enfoque heurístico que mide cambio de intensidad en la banda superior del rostro. Resulta sensible a iluminación.
- Boca: usa `haarcascade_mcs_mouth.xml`; la relación `altura_boca / altura_rostro` es un umbral configurable.# Detection_Eye_Eyebrow_Mouth_OpenCV.github.io
