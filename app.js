// Calco AR — proyecta una imagen sobre una superficie horizontal para calcarla.
// Motor: 8th Wall open source (MIT) + módulo SLAM del binario de Niantic Spatial (ver index.html).
import * as THREE from 'three'

// El módulo XR8.Threejs busca three.js en window.THREE.
window.THREE = THREE

const $ = (id) => document.getElementById(id)
const params = new URLSearchParams(location.search)

const MAX_TEX = 2048        // lado máximo de la textura (cuida la memoria de GPU en iPhone)
const CAMERA_HEIGHT = 3     // altura inicial de la cámara en unidades de escena; el suelo es y = 0
const MAX_POINTS = 2048     // puntos de referencia del SLAM que se pueden dibujar
const LINE_COLORS = ['#ff2bd6', '#00d5ff', '#ff2a2a', '#000000']

const state = {
  canvas: null,         // imagen reescalada (HTMLCanvasElement)
  aspect: 1,            // alto / ancho
  previewURL: null,
  phase: 'idle',        // idle | placing | placed
  locked: false,
  opacity: 0.6,
  mode: 0,              // 0 imagen, 1 líneas, 2 tinta
  detail: 0.5,
  colorIdx: 0,
  flip: false,
  showPoints: false,
  panelHidden: false,
  absolute: false,
  xrReady: false,
  running: false,
}

// ---------------------------------------------------------------------------
// Imagen
// ---------------------------------------------------------------------------

function loadImage(url, cors) {
  return new Promise((resolve, reject) => {
    const img = new Image()
    if (cors) img.crossOrigin = 'anonymous'
    img.onload = () => resolve(img)
    img.onerror = () => reject(new Error('No se pudo cargar la imagen.'))
    img.src = url
  })
}

// Reescala a MAX_TEX y la deja en un canvas (el navegador ya aplica la rotación EXIF).
function imageToCanvas(img) {
  const w0 = img.naturalWidth
  const h0 = img.naturalHeight
  const k = Math.min(1, MAX_TEX / Math.max(w0, h0))
  const c = document.createElement('canvas')
  c.width = Math.max(1, Math.round(w0 * k))
  c.height = Math.max(1, Math.round(h0 * k))
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height)
  return c
}

async function setImageFromURL(url, cors = false) {
  const img = await loadImage(url, cors)
  state.canvas = imageToCanvas(img)
  state.aspect = state.canvas.height / state.canvas.width
  const preview = $('preview')
  preview.src = url
  preview.hidden = false
  $('pickLabel').textContent = 'Cambiar imagen'
  if (material) applyTexture()
  updateStartButton()
}

$('file').addEventListener('change', async (e) => {
  const file = e.target.files && e.target.files[0]
  e.target.value = ''
  if (!file) return
  if (state.previewURL) URL.revokeObjectURL(state.previewURL)
  state.previewURL = URL.createObjectURL(file)
  try {
    await setImageFromURL(state.previewURL)
    $('startMsg').hidden = true
  } catch (err) {
    showStartMsg(err.message)
  }
})

// Imagen por URL: ?img=https://... (el servidor de la imagen debe permitir CORS)
if (params.get('img')) {
  setImageFromURL(params.get('img'), true).catch(() => {
    showStartMsg('No se pudo cargar la imagen del enlace (¿el sitio no permite CORS?). Elige una del teléfono.')
  })
}

function showStartMsg(text) {
  $('startMsg').textContent = text
  $('startMsg').hidden = false
}

// ---------------------------------------------------------------------------
// Arranque del motor
// ---------------------------------------------------------------------------

function updateStartButton() {
  const b = $('btnStart')
  if (!state.xrReady) {
    b.disabled = true
    b.textContent = 'Cargando motor AR…'
  } else if (!state.canvas) {
    b.disabled = true
    b.textContent = 'Primero elige una imagen'
  } else {
    b.disabled = false
    b.textContent = 'Abrir cámara'
  }
}

function onXrLoaded() {
  state.xrReady = true
  updateStartButton()
}
window.XR8 ? onXrLoaded() : window.addEventListener('xrloaded', onXrLoaded)

const INCOMPAT = {
  1: 'sistema operativo no compatible',
  2: 'navegador no compatible',
  3: 'el navegador no da acceso a los sensores de movimiento',
  4: 'el navegador no da acceso a la cámara',
  5: 'el navegador no soporta WebAssembly',
}

// Se llama directo desde el toque del usuario: iOS solo pide permisos de cámara y movimiento así.
function startAR() {
  if (state.running || !state.canvas) return
  const XR8 = window.XR8
  // ?debug=any salta el chequeo de dispositivo (para probar la página en escritorio; sin SLAM real)
  const allowed = params.get('debug') === 'any'
    ? XR8.XrConfig.device().ANY
    : XR8.XrConfig.device().MOBILE_AND_HEADSETS

  if (!XR8.XrDevice.isDeviceBrowserCompatible({allowedDevices: allowed})) {
    const reasons = (XR8.XrDevice.incompatibleReasons() || []).map((r) => INCOMPAT[r] || `motivo ${r}`)
    showError(
      'Este dispositivo o navegador no puede hacer AR sobre superficies' +
      (reasons.length ? ` (${reasons.join(', ')})` : '') +
      `. Abre ${location.origin + location.pathname} en el teléfono: Safari en iPhone o Chrome en Android.`,
    )
    return
  }

  state.running = true
  state.absolute = $('absScale').checked
  XR8.XrController.configure({
    enableWorldPoints: true,
    scale: state.absolute ? 'absolute' : 'responsive',
  })
  XR8.addCameraPipelineModules([
    XR8.GlTextureRenderer.pipelineModule(), // dibuja la imagen de la cámara
    XR8.Threejs.pipelineModule(),           // crea la escena three.js sincronizada con la cámara
    XR8.XrController.pipelineModule(),      // seguimiento de superficies (SLAM)
    calcoModule(),
  ])

  $('start').hidden = true
  $('ar').hidden = false
  fitCanvas()
  XR8.run({canvas: $('camerafeed'), allowedDevices: allowed})
  requestWakeLock()
}
$('btnStart').addEventListener('click', startAR)

function fitCanvas() {
  const cv = $('camerafeed')
  const dpr = Math.min(window.devicePixelRatio || 1, 2)
  cv.width = Math.round(cv.clientWidth * dpr)
  cv.height = Math.round(cv.clientHeight * dpr)
}
window.addEventListener('resize', () => state.running && fitCanvas())

// Mantener la pantalla encendida mientras se calca
let wakeLock = null
async function requestWakeLock() {
  try {
    wakeLock = await navigator.wakeLock?.request('screen')
  } catch {
    wakeLock = null
  }
}
document.addEventListener('visibilitychange', () => {
  if (state.running && document.visibilityState === 'visible') requestWakeLock()
})

function showError(text) {
  $('errorMsg').textContent = text
  $('error').hidden = false
}

// ---------------------------------------------------------------------------
// Escena
// ---------------------------------------------------------------------------

let scene, camera, renderer
let holder, imageMesh, frameLines, centerMark, pointsObj
let material, texture

const FRAG = /* glsl */ `
  uniform sampler2D map;
  uniform vec2 texel;
  uniform float opacity;
  uniform float mode;
  uniform float threshold;
  uniform float flip;
  uniform vec3 lineColor;
  varying vec2 vUv;

  // Luminancia; lo transparente cuenta como blanco (papel)
  float lum(vec2 uv) {
    vec4 c = texture2D(map, uv);
    return mix(1.0, dot(c.rgb, vec3(0.299, 0.587, 0.114)), c.a);
  }

  void main() {
    vec2 uv = vec2(flip > 0.5 ? 1.0 - vUv.x : vUv.x, vUv.y);
    vec4 c = texture2D(map, uv);

    if (mode < 0.5) {               // Imagen original
      gl_FragColor = vec4(c.rgb, c.a * opacity);
      return;
    }

    float a;
    if (mode < 1.5) {               // Líneas: bordes con Sobel
      float tl = lum(uv + texel * vec2(-1.0,  1.0));
      float t  = lum(uv + texel * vec2( 0.0,  1.0));
      float tr = lum(uv + texel * vec2( 1.0,  1.0));
      float l  = lum(uv + texel * vec2(-1.0,  0.0));
      float r  = lum(uv + texel * vec2( 1.0,  0.0));
      float bl = lum(uv + texel * vec2(-1.0, -1.0));
      float b  = lum(uv + texel * vec2( 0.0, -1.0));
      float br = lum(uv + texel * vec2( 1.0, -1.0));
      float gx = (tr + 2.0 * r + br) - (tl + 2.0 * l + bl);
      float gy = (tl + 2.0 * t + tr) - (bl + 2.0 * b + br);
      float g = length(vec2(gx, gy));
      a = smoothstep(threshold, threshold * 1.6 + 0.02, g);
    } else {                        // Tinta: solo las zonas oscuras
      a = 1.0 - smoothstep(threshold - 0.03, threshold + 0.03, lum(uv));
    }
    gl_FragColor = vec4(lineColor, a * opacity);
  }
`

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`

function planeGeometry() {
  // Plano acostado (XZ): el borde superior de la imagen apunta a -Z
  return new THREE.PlaneGeometry(1, state.aspect).rotateX(-Math.PI / 2)
}

function buildScene() {
  holder = new THREE.Group()
  holder.visible = false
  scene.add(holder)

  material = new THREE.ShaderMaterial({
    uniforms: {
      map: {value: null},
      texel: {value: new THREE.Vector2(1 / 1024, 1 / 1024)},
      opacity: {value: state.opacity},
      mode: {value: 0},
      threshold: {value: 0.5},
      flip: {value: 0},
      lineColor: {value: new THREE.Vector3(1, 0, 1)},
    },
    vertexShader: VERT,
    fragmentShader: FRAG,
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
  })
  imageMesh = new THREE.Mesh(planeGeometry(), material)
  holder.add(imageMesh)

  frameLines = new THREE.LineSegments(
    new THREE.EdgesGeometry(imageMesh.geometry),
    new THREE.LineBasicMaterial({color: 0xffffff, transparent: true, opacity: 0.9}),
  )
  holder.add(frameLines)

  centerMark = new THREE.Mesh(
    new THREE.RingGeometry(0.025, 0.037, 40).rotateX(-Math.PI / 2),
    new THREE.MeshBasicMaterial({color: 0xffffff, transparent: true, opacity: 0.9, depthWrite: false}),
  )
  centerMark.position.y = 0.001
  holder.add(centerMark)

  const pGeo = new THREE.BufferGeometry()
  pGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(MAX_POINTS * 3), 3))
  pGeo.setDrawRange(0, 0)
  pointsObj = new THREE.Points(
    pGeo,
    new THREE.PointsMaterial({color: 0x9dff3d, size: 8, sizeAttenuation: false, depthTest: false}),
  )
  pointsObj.frustumCulled = false
  pointsObj.renderOrder = 2
  pointsObj.visible = false
  scene.add(pointsObj)

  applyTexture()
  applyLook()
}

function applyTexture() {
  if (!material || !state.canvas) return
  if (texture) texture.dispose()
  texture = new THREE.CanvasTexture(state.canvas)
  texture.minFilter = THREE.LinearMipmapLinearFilter
  texture.anisotropy = renderer.capabilities.getMaxAnisotropy()
  material.uniforms.map.value = texture

  // En imágenes grandes el Sobel mira un poco más lejos para que las líneas no salgan demasiado finas
  const w = state.canvas.width
  const h = state.canvas.height
  const k = Math.max(1, Math.round(Math.max(w, h) / 1024))
  material.uniforms.texel.value.set(k / w, k / h)

  imageMesh.geometry.dispose()
  imageMesh.geometry = planeGeometry()
  frameLines.geometry.dispose()
  frameLines.geometry = new THREE.EdgesGeometry(imageMesh.geometry)
}

function hexToVec3(hex, out) {
  const n = parseInt(hex.slice(1), 16)
  return out.set(((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255)
}

function applyLook() {
  $('btnColor').style.background = LINE_COLORS[state.colorIdx]
  $('detailRow').hidden = state.mode === 0
  $('detailLbl').textContent = state.mode === 1 ? 'Detalle' : 'Umbral'
  document.querySelectorAll('#modes button').forEach((b) => {
    b.classList.toggle('on', Number(b.dataset.mode) === state.mode)
  })
  $('btnFlip').classList.toggle('on', state.flip)
  $('btnPoints').classList.toggle('on', state.showPoints)
  $('btnLock').classList.toggle('on', state.locked)
  $('btnLock').textContent = state.locked ? 'Bloqueada' : 'Bloquear'
  $('gestureHint').textContent = state.locked
    ? 'Imagen bloqueada: toca «Bloqueada» para volver a moverla'
    : 'Arrastra para mover · pellizca para escalar · gira con dos dedos'

  if (!material) return
  const u = material.uniforms
  u.opacity.value = state.opacity
  u.mode.value = state.mode
  u.threshold.value = state.mode === 1
    ? 0.05 + (1 - state.detail) * 1.2   // Líneas: más detalle = umbral de borde más bajo
    : 0.15 + state.detail * 0.7         // Tinta: corte de luminancia
  u.flip.value = state.flip ? 1 : 0
  hexToVec3(LINE_COLORS[state.colorIdx], u.lineColor.value)
  if (pointsObj) pointsObj.visible = state.showPoints
}

// ---------------------------------------------------------------------------
// Rayos contra el suelo (plano y = 0)
// ---------------------------------------------------------------------------

const groundPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0)
const raycaster = new THREE.Raycaster()
const ndc = new THREE.Vector2()

function groundHit(clientX, clientY, out) {
  const r = $('camerafeed').getBoundingClientRect()
  ndc.set(((clientX - r.left) / r.width) * 2 - 1, -((clientY - r.top) / r.height) * 2 + 1)
  camera.updateMatrixWorld()
  raycaster.setFromCamera(ndc, camera)
  return raycaster.ray.intersectPlane(groundPlane, out)
}

const camPos = new THREE.Vector3()
const camQuat = new THREE.Quaternion()
const vUp = new THREE.Vector3()
const vFwd = new THREE.Vector3()
const centerHit = new THREE.Vector3()

// Ángulo para que el borde superior de la imagen apunte "hacia adelante" en pantalla
function facingAngle() {
  camera.getWorldQuaternion(camQuat)
  vUp.set(0, 1, 0).applyQuaternion(camQuat)
  vFwd.set(0, 0, -1).applyQuaternion(camQuat)
  const vx = vUp.x + vFwd.x
  const vz = vUp.z + vFwd.z
  if (Math.hypot(vx, vz) < 1e-6) return holder.rotation.y
  return Math.atan2(-vx, -vz)
}

// Fase de colocación: la imagen sigue al centro de la pantalla
function updateGhost() {
  const r = $('camerafeed').getBoundingClientRect()
  const hit = groundHit(r.left + r.width / 2, r.top + r.height / 2, centerHit)
  $('btnPlace').disabled = !hit
  if (!hit) {
    holder.visible = false
    return
  }
  holder.visible = true
  holder.position.copy(hit)
  holder.rotation.set(0, facingAngle(), 0)

  // Tamaño inicial: ~70% de lo que se ve en pantalla a esa distancia
  camera.getWorldPosition(camPos)
  const d = camPos.distanceTo(hit)
  const p = camera.projectionMatrix.elements
  const visW = (2 * d) / p[0]
  const visH = (2 * d) / p[5]
  holder.scale.setScalar(0.7 * Math.min(visW, visH / state.aspect))
}

function updatePoints(worldPoints) {
  const geo = pointsObj.geometry
  const arr = geo.attributes.position.array
  const n = worldPoints ? Math.min(worldPoints.length, MAX_POINTS) : 0
  for (let i = 0; i < n; i++) {
    const p = worldPoints[i].position
    arr[i * 3] = p.x
    arr[i * 3 + 1] = p.y
    arr[i * 3 + 2] = p.z
  }
  geo.attributes.position.needsUpdate = true
  geo.setDrawRange(0, n)
}

// ---------------------------------------------------------------------------
// Estado del seguimiento (para comparar superficies)
// ---------------------------------------------------------------------------

let statusText = ''
let statusT = 0

function updateStatus(reality, fps) {
  const now = performance.now()
  if (now - statusT < 250) return
  statusT = now

  const n = reality.worldPoints ? reality.worldPoints.length : 0
  let label
  let ok = false
  if (reality.trackingStatus === 'NORMAL') {
    label = 'Seguimiento OK'
    ok = true
  } else if (reality.trackingReason === 'INITIALIZING') {
    label = 'Iniciando: mueve el teléfono despacio'
  } else {
    label = 'Seguimiento limitado'
  }
  const text = `${label} · ${n} pts · ${fps} fps`
  if (text !== statusText) {
    statusText = text
    const el = $('status')
    el.textContent = text
    el.classList.toggle('ok', ok)
    el.classList.toggle('warn', !ok)
  }

  if (state.absolute && state.phase === 'placed') {
    $('sizeCm').textContent = (holder.scale.x * 100).toFixed(1)
  }
}

// ---------------------------------------------------------------------------
// Módulo de la cámara de 8th Wall
// ---------------------------------------------------------------------------

function calcoModule() {
  let frames = 0
  let fpsT = performance.now()
  let fps = 0

  return {
    name: 'calco',

    onStart: () => {
      ;({scene, camera, renderer} = window.XR8.Threejs.xrScene())
      buildScene()
      // El suelo queda en y = 0 y la cámara arranca a CAMERA_HEIGHT sobre él
      camera.position.set(0, CAMERA_HEIGHT, 0)
      window.XR8.XrController.updateCameraProjectionMatrix({
        origin: camera.position,
        facing: camera.quaternion,
      })
      setPhase('placing')
    },

    onUpdate: ({processCpuResult}) => {
      const reality = processCpuResult.reality
      if (!reality || !holder) return

      frames++
      const now = performance.now()
      if (now - fpsT >= 1000) {
        fps = Math.round((frames * 1000) / (now - fpsT))
        frames = 0
        fpsT = now
      }

      updateStatus(reality, fps)
      if (state.showPoints) updatePoints(reality.worldPoints)
      if (state.phase === 'placing') updateGhost()
    },

    onCameraStatusChange: ({status}) => {
      if (status === 'failed') {
        showError(
          'No se pudo abrir la cámara. Revisa que el navegador tenga permiso de cámara y movimiento. ' +
          'Si estás dentro de WhatsApp o Instagram, abre el enlace en Safari o Chrome.',
        )
      }
    },

    onException: (err) => {
      console.error('[calco] excepción del motor', err)
      showError('El motor AR se detuvo: ' + ((err && err.message) || String(err)))
    },
  }
}

// ---------------------------------------------------------------------------
// Fases e interfaz
// ---------------------------------------------------------------------------

function setPhase(phase) {
  state.phase = phase
  const placing = phase === 'placing'
  $('placeBar').hidden = !placing
  $('panel').hidden = placing || state.panelHidden
  $('btnShowPanel').hidden = placing || !state.panelHidden
  $('sizeRow').hidden = placing || !state.absolute
  if (frameLines) frameLines.visible = placing
  if (centerMark) centerMark.visible = placing
  if (placing) holder.visible = false
}

$('btnPlace').addEventListener('click', () => {
  if (state.phase === 'placing' && holder.visible) setPhase('placed')
})

$('btnReplace').addEventListener('click', () => setPhase('placing'))

$('btnRecenter').addEventListener('click', () => {
  if (!state.running || !camera) return
  window.XR8.XrController.recenter()
  setPhase('placing')
})

$('opacity').addEventListener('input', (e) => {
  state.opacity = Number(e.target.value)
  applyLook()
})

$('detail').addEventListener('input', (e) => {
  state.detail = Number(e.target.value)
  applyLook()
})

$('modes').addEventListener('click', (e) => {
  const b = e.target.closest('button[data-mode]')
  if (!b) return
  state.mode = Number(b.dataset.mode)
  applyLook()
})

$('btnColor').addEventListener('click', () => {
  state.colorIdx = (state.colorIdx + 1) % LINE_COLORS.length
  applyLook()
})

$('btnFlip').addEventListener('click', () => {
  state.flip = !state.flip
  applyLook()
})

$('btnLock').addEventListener('click', () => {
  state.locked = !state.locked
  pointers.clear()
  prevHits = null
  applyLook()
})

$('btnPoints').addEventListener('click', () => {
  state.showPoints = !state.showPoints
  applyLook()
})

$('btnImage').addEventListener('click', () => $('file').click())

$('btnHide').addEventListener('click', () => {
  state.panelHidden = true
  setPhase(state.phase)
})

$('btnShowPanel').addEventListener('click', () => {
  state.panelHidden = false
  setPhase(state.phase)
})

// Evita el zoom de página en iOS
document.addEventListener('gesturestart', (e) => e.preventDefault())

// ---------------------------------------------------------------------------
// Gestos: 1 dedo mueve; 2 dedos escalan y giran (calculado sobre el suelo)
// ---------------------------------------------------------------------------

const gestureEl = $('gesture')
const pointers = new Map()
let prevHits = null
const hitA = new THREE.Vector3()
const hitB = new THREE.Vector3()

function gesturesEnabled() {
  return state.phase === 'placed' && !state.locked && !!camera
}

function snapshotHits() {
  const pts = [...pointers.values()]
  if (!camera || pts.length === 0 || pts.length > 2) {
    prevHits = null
    return
  }
  prevHits = pts.map((p) => groundHit(p.x, p.y, new THREE.Vector3()))
  if (prevHits.some((h) => !h)) prevHits = null
}

function applyGesture() {
  const pts = [...pointers.values()]
  if (!prevHits || pts.length !== prevHits.length) {
    snapshotHits()
    return
  }

  if (pts.length === 1) {
    const h = groundHit(pts[0].x, pts[0].y, hitA)
    if (!h) return
    holder.position.x += h.x - prevHits[0].x
    holder.position.z += h.z - prevHits[0].z
    prevHits[0].copy(h)
    return
  }

  const a = groundHit(pts[0].x, pts[0].y, hitA)
  const b = a && groundHit(pts[1].x, pts[1].y, hitB)
  if (!a || !b) return
  const [pa, pb] = prevHits
  const ox = pb.x - pa.x
  const oz = pb.z - pa.z
  const nx = b.x - a.x
  const nz = b.z - a.z
  const lenOld = Math.hypot(ox, oz)
  const lenNew = Math.hypot(nx, nz)
  if (lenOld < 1e-5 || lenNew < 1e-5) return

  const newScale = THREE.MathUtils.clamp((holder.scale.x * lenNew) / lenOld, 0.01, 100)
  const ds = newScale / holder.scale.x
  // Giro alrededor de Y: un ángulo α lleva atan2(z, x) a atan2(z, x) - α
  const alpha = Math.atan2(oz, ox) - Math.atan2(nz, nx)
  const c = Math.cos(alpha)
  const s = Math.sin(alpha)

  // Transformación de semejanza que mantiene la imagen bajo los dedos
  const dx = (holder.position.x - (pa.x + pb.x) / 2) * ds
  const dz = (holder.position.z - (pa.z + pb.z) / 2) * ds
  holder.position.x = (a.x + b.x) / 2 + dx * c + dz * s
  holder.position.z = (a.z + b.z) / 2 - dx * s + dz * c
  holder.rotation.y += alpha
  holder.scale.setScalar(newScale)
  pa.copy(a)
  pb.copy(b)
}

gestureEl.addEventListener('pointerdown', (e) => {
  if (!gesturesEnabled()) return
  gestureEl.setPointerCapture(e.pointerId)
  pointers.set(e.pointerId, {x: e.clientX, y: e.clientY})
  snapshotHits()
})

gestureEl.addEventListener('pointermove', (e) => {
  if (!pointers.has(e.pointerId)) return
  pointers.set(e.pointerId, {x: e.clientX, y: e.clientY})
  if (gesturesEnabled()) applyGesture()
})

function endPointer(e) {
  pointers.delete(e.pointerId)
  snapshotHits()
}
gestureEl.addEventListener('pointerup', endPointer)
gestureEl.addEventListener('pointercancel', endPointer)

applyLook()
updateStartButton()
