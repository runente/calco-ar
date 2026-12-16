# Calco AR

Página web para el teléfono: eliges una imagen, la colocas en AR sobre una superficie horizontal
(mesa o piso) y la calcas en papel mirando a través de la pantalla.

**Web pública:** https://runente.github.io/calco-ar/
(repo: https://github.com/runente/calco-ar)

## Cómo se usa

1. Abre el enlace en **Safari (iPhone)** o **Chrome (Android)**. Dentro de WhatsApp o Instagram la cámara suele fallar.
2. **Elegir imagen** (galería, cámara o archivos) → **Abrir cámara** → acepta los permisos de cámara y movimiento.
3. Mueve el teléfono despacio unos segundos hasta que el indicador diga **Seguimiento OK**.
4. La imagen sigue al centro de la pantalla: apunta y toca **Colocar aquí**.
5. Ajusta: 1 dedo mueve, 2 dedos escalan y giran. Después toca **Bloquear** para que la mano no la mueva al dibujar.

Controles:

| Control | Qué hace |
|---|---|
| Opacidad | transparencia de la imagen |
| Imagen / Líneas / Tinta | original · contornos (Sobel) · solo zonas oscuras |
| Detalle / Umbral | sensibilidad de Líneas o corte de Tinta; el círculo cambia el color de línea |
| Espejo | voltea horizontalmente |
| Reubicar | vuelve a la fase de colocación |
| Puntos | dibuja los puntos de referencia que ve el SLAM |
| Ocultar | esconde el panel (botón «Controles» para volver) |
| ↻ | reinicia el seguimiento (`XR8.XrController.recenter()`) |

Parámetros por URL:

- `?img=https://…` precarga una imagen (el servidor de la imagen debe permitir CORS).
- `?debug=any` salta el chequeo de dispositivo para probar la interfaz en escritorio (sin SLAM real).

El indicador de arriba muestra `estado · puntos · fps`: los **puntos** son las referencias que el SLAM
encuentra en la escena; sirven para comparar superficies.

## Protocolo de prueba de superficies

Para cada superficie (hoja blanca sola, hoja sobre madera, mantel, periódico, baldosa…):

1. Coloca la imagen, bloquéala y anota los **pts** después de unos 10 s.
2. Marca con lápiz en el papel una esquina de la imagen.
3. Dibuja 1 o 2 minutos moviendo la mano dentro del cuadro y el teléfono un poco.
4. Mira cuántos mm se corrió la esquina respecto a tu marca (deriva).

| Superficie | pts (10 s) | Deriva (mm) | Notas |
|---|---|---|---|
| Hoja blanca sola | | | |
| Hoja sobre madera | | | |
| | | | |

## Técnica

- `index.html` + `style.css` + `app.js`, sin build. three.js r162 por import map (jsDelivr).
- Motor: **8th Wall open source** (`@8thwall/engine@0.1.0`, MIT). El open source no trae SLAM; se carga
  el módulo `slam` del binario oficial (`@8thwall/engine-binary@1.0.0/dist/xr-slam.js`) con
  `data-preload-chunks="slam: <url>"`, como indica el README del motor. No usa app key.
- El binario es cerrado, con licencia de uso limitado y sin mantenimiento futuro: se puede usar y
  distribuir sin modificarlo. La página muestra el aviso de atribución en la pantalla de inicio.
- Escena: suelo en `y = 0`, cámara arranca a `y = 3` (`updateCameraProjectionMatrix`). La colocación y los
  gestos lanzan rayos contra ese plano, así la imagen queda siempre perfectamente horizontal.
- «Escala real en cm» activa `scale: 'absolute'` (unidades en metros) y muestra el ancho de la imagen.

## Desarrollo local

La cámara exige HTTPS en el teléfono. Para probar en escritorio basta un servidor estático:

```bash
python3 -m http.server 8000   # y abrir http://localhost:8000/?debug=any
```

Para publicar: `git push` a `main`; GitHub Pages sirve la raíz del repo.
