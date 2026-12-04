// The live view's globe: land as a dot lattice, a glowing dot per country with
// visitors, a ring for each event as it arrives, and a flag label on the
// busiest countries.
//
// It is drawn with WebGL so a frame costs the CPU almost nothing: the land is
// one static vertex buffer uploaded once, the rotation is one uniform, and the
// rings grow in the shaders from their start time. Data changes rewrite a
// buffer of a few hundred floats; the frames in between write two uniforms
// and issue two draw calls. Frames run only while something moves: never in
// a background tab or off screen, and with reduced motion only while a ring
// is still growing.
import { countryCentres, landMask, latticePoints } from "./globe.gen.ts"
import { latLonOf } from "./lattice.ts"
import { countryName, flag } from "./ui.ts"

export interface GlobeData {
  // [country code, visitors], busiest first
  readonly countries: ReadonlyArray<readonly [string, number]>
  // [country code, path] for each event since the last data
  readonly pings: ReadonlyArray<readonly [string, string]>
}

export interface Globe {
  readonly update: (data: GlobeData) => void
  readonly destroy: () => void
}

const radians = Math.PI / 180
// The globe's radius as a share of half the canvas, leaving room for halos.
const radiusShare = 0.9
// Auto rotation, in radians a second: one turn in about 70 seconds.
const spinSpeed = 0.09
// Seconds a ring takes to grow and fade.
const pingLife = 2.2
const maxMarkers = 320
const maxLabels = 8
// 30 frames a second is smooth for a slow spin and halves the work of 60.
const frameInterval = 1000 / 30 - 2

const unitVector = (lat: number, lon: number, out: Float32Array, at: number) => {
  const phi = lat * radians
  const lambda = lon * radians
  out[at] = Math.cos(phi) * Math.sin(lambda)
  out[at + 1] = Math.sin(phi)
  out[at + 2] = Math.cos(phi) * Math.cos(lambda)
}

// The land lattice, built once per page from the mask.
let landPoints: Float32Array | undefined
const land = () => {
  if (landPoints !== undefined) return landPoints
  const mask = Uint8Array.from(atob(landMask), (c) => c.charCodeAt(0))
  let count = 0
  for (const byte of mask) for (let bits = byte; bits !== 0; bits &= bits - 1) count++
  const points = new Float32Array(count * 3)
  let at = 0
  for (let i = 0; i < latticePoints; i++) {
    if ((mask[i >> 3]! & (1 << (i & 7))) === 0) continue
    const [lat, lon] = latLonOf(i, latticePoints)
    unitVector(lat, lon, points, at)
    at += 3
  }
  landPoints = points
  return points
}

let centres: Map<string, readonly [number, number]> | undefined
const centreOf = (code: string) => {
  if (centres === undefined) {
    centres = new Map()
    for (const entry of countryCentres.split(";")) {
      const [cc = "", lat = "0", lon = "0"] = entry.split(/[:,]/)
      centres.set(cc, [Number(lat), Number(lon)])
    }
  }
  return centres.get(code)
}

const landVertex = `
attribute vec3 aPos;
uniform mat3 uRot;
uniform float uSize;
varying float vZ;
void main() {
  vec3 p = uRot * aPos;
  vZ = p.z;
  if (p.z < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); gl_PointSize = 0.0; return; }
  gl_Position = vec4(p.xy * ${radiusShare.toFixed(2)}, 0.0, 1.0);
  gl_PointSize = uSize * (0.35 + 0.65 * p.z);
}`

const landFragment = `
precision mediump float;
uniform vec3 uColor;
varying float vZ;
void main() {
  float a = 0.18 + 0.82 * vZ;
  gl_FragColor = vec4(uColor * a, a);
}`

// aInfo: x is 0 for a country's dot and 1 for a ring, y the size in CSS
// pixels, z the start time of a ring in seconds.
const markerVertex = `
attribute vec3 aPos;
attribute vec3 aInfo;
uniform mat3 uRot;
uniform float uTime;
uniform float uPixel;
varying float vKind;
varying float vAge;
varying float vFade;
void main() {
  vec3 p = uRot * aPos;
  vKind = aInfo.x;
  vAge = (uTime - aInfo.z) / ${pingLife.toFixed(1)};
  vFade = smoothstep(-0.02, 0.2, p.z);
  if (p.z < -0.02 || (vKind > 0.5 && (vAge < 0.0 || vAge > 1.0))) {
    gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
    gl_PointSize = 0.0;
    return;
  }
  gl_Position = vec4(p.xy * ${radiusShare.toFixed(2)}, 0.0, 1.0);
  gl_PointSize = aInfo.y * uPixel;
}`

const markerFragment = `
precision mediump float;
uniform vec3 uColor;
uniform float uPulse;
varying float vKind;
varying float vAge;
varying float vFade;
void main() {
  float d = length(gl_PointCoord - 0.5) * 2.0;
  float a;
  if (vKind > 0.5) {
    float r = 0.15 + 0.85 * sqrt(vAge);
    a = (1.0 - smoothstep(0.0, 0.1, abs(d - r))) * (1.0 - vAge) * 0.9;
  } else {
    float core = 1.0 - smoothstep(0.22, 0.3, d);
    float halo = (1.0 - smoothstep(0.3, 1.0, d)) * (0.22 + 0.12 * uPulse);
    a = max(core, halo);
  }
  a *= vFade;
  if (a < 0.004) discard;
  gl_FragColor = vec4(uColor * a, a);
}`

const compile = (gl: WebGLRenderingContext, vertex: string, fragment: string) => {
  const program = gl.createProgram()
  for (const [type, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
    const shader = gl.createShader(type)
    if (shader === null) return undefined
    gl.shaderSource(shader, source)
    gl.compileShader(shader)
    gl.attachShader(program, shader)
  }
  gl.linkProgram(program)
  return gl.getProgramParameter(program, gl.LINK_STATUS) ? program : undefined
}

// "#257de0" or "rgb(37 125 224)" to 0..1 channels.
const parseColor = (value: string): readonly [number, number, number] => {
  const hex = value.trim().match(/^#([0-9a-f]{6})$/i)?.[1]
  const [r = 0, g = 0, b = 0] = hex === undefined
    ? (value.match(/[\d.]+/g) ?? []).map(Number)
    : [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16))
  return [r / 255, g / 255, b / 255]
}

interface Marker {
  readonly lat: number
  readonly lon: number
  readonly kind: 0 | 1
  readonly size: number
  readonly start: number
}

// Draws the globe into `host`, an empty element that sets its size. Returns
// undefined where WebGL isn't available; the host then shows what the view
// put in it.
export const createGlobe = (host: HTMLElement): Globe | undefined => {
  const canvas = document.createElement("canvas")
  canvas.className = "absolute inset-0 size-full touch-none cursor-grab active:cursor-grabbing"
  const gl = canvas.getContext("webgl", {
    alpha: true,
    antialias: false,
    depth: false,
    stencil: false,
    premultipliedAlpha: true,
    powerPreference: "low-power"
  })
  if (gl === null) return undefined
  const landProgram = compile(gl, landVertex, landFragment)
  const markerProgram = compile(gl, markerVertex, markerFragment)
  if (landProgram === undefined || markerProgram === undefined) return undefined
  host.replaceChildren(canvas)

  const labelLayer = document.createElement("div")
  labelLayer.className = "pointer-events-none absolute inset-0"
  host.append(labelLayer)

  const points = land()
  const landBuffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, landBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, points, gl.STATIC_DRAW)
  const landCount = points.length / 3

  const markerData = new Float32Array(maxMarkers * 6)
  const markerBuffer = gl.createBuffer()
  gl.bindBuffer(gl.ARRAY_BUFFER, markerBuffer)
  gl.bufferData(gl.ARRAY_BUFFER, markerData.byteLength, gl.DYNAMIC_DRAW)
  let markerCount = 0

  const at = {
    landPos: gl.getAttribLocation(landProgram, "aPos"),
    landRot: gl.getUniformLocation(landProgram, "uRot"),
    landSize: gl.getUniformLocation(landProgram, "uSize"),
    landColor: gl.getUniformLocation(landProgram, "uColor"),
    markerPos: gl.getAttribLocation(markerProgram, "aPos"),
    markerInfo: gl.getAttribLocation(markerProgram, "aInfo"),
    markerRot: gl.getUniformLocation(markerProgram, "uRot"),
    markerTime: gl.getUniformLocation(markerProgram, "uTime"),
    markerPixel: gl.getUniformLocation(markerProgram, "uPixel"),
    markerColor: gl.getUniformLocation(markerProgram, "uColor"),
    markerPulse: gl.getUniformLocation(markerProgram, "uPulse")
  }

  gl.enable(gl.BLEND)
  gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA)
  gl.clearColor(0, 0, 0, 0)

  // Colours follow the dashboard's tokens, light or dark.
  let landColor = parseColor("#8b8b8b")
  let markColor = parseColor("#257de0")
  const readColors = () => {
    const style = getComputedStyle(host)
    landColor = parseColor(style.getPropertyValue("--color-ink-3") || "#8b8b8b")
    markColor = parseColor(style.getPropertyValue("--color-mark") || "#257de0")
  }
  readColors()

  // View state. Yaw turns the globe about its axis, tilt shows the north.
  let yaw = 0
  let tilt = 18 * radians
  let spin = spinSpeed
  let centred = false
  let dragging = false
  let lastX = 0
  let lastY = 0
  let lastMoveAt = 0
  const reducedMotion = matchMedia("(prefers-reduced-motion: reduce)")
  const clock0 = performance.now()
  const seconds = () => (performance.now() - clock0) / 1000
  const rotation = new Float32Array(9)

  let markers: Array<Marker> = []
  let labels: Array<{ readonly el: HTMLElement; readonly lat: number; readonly lon: number }> = []
  let lastPingEnd = 0

  const resize = () => {
    const dpr = Math.min(devicePixelRatio || 1, 2)
    const width = Math.max(1, Math.round(canvas.clientWidth * dpr))
    const height = Math.max(1, Math.round(canvas.clientHeight * dpr))
    if (canvas.width !== width || canvas.height !== height) {
      canvas.width = width
      canvas.height = height
    }
  }

  const writeRotation = () => {
    // Rx(tilt) · Ry(yaw), column-major.
    const cy = Math.cos(yaw)
    const sy = Math.sin(yaw)
    const cx = Math.cos(tilt)
    const sx = Math.sin(tilt)
    rotation.set([cy, sx * sy, -cx * sy, 0, cx, sx, sy, -sx * cy, cx * cy])
  }

  // Screen position of a point, in CSS pixels, and how far it faces us.
  const project = (lat: number, lon: number) => {
    const phi = lat * radians
    const lambda = lon * radians
    const x = Math.cos(phi) * Math.sin(lambda)
    const y = Math.sin(phi)
    const z = Math.cos(phi) * Math.cos(lambda)
    const r = rotation
    const px = r[0]! * x + r[3]! * y + r[6]! * z
    const py = r[1]! * x + r[4]! * y + r[7]! * z
    const pz = r[2]! * x + r[5]! * y + r[8]! * z
    const half = canvas.clientWidth / 2
    return { x: half + px * half * radiusShare, y: half - py * half * radiusShare, z: pz }
  }

  const writeMarkers = (now: number) => {
    markers = markers.filter((m) => m.kind === 0 || now - m.start < pingLife)
    if (markers.length > maxMarkers) markers = markers.slice(markers.length - maxMarkers)
    const scratch = new Float32Array(3)
    markers.forEach((m, i) => {
      unitVector(m.lat, m.lon, scratch, 0)
      markerData.set(scratch, i * 6)
      markerData[i * 6 + 3] = m.kind
      markerData[i * 6 + 4] = m.size
      markerData[i * 6 + 5] = m.start
    })
    markerCount = markers.length
    gl.bindBuffer(gl.ARRAY_BUFFER, markerBuffer)
    gl.bufferSubData(gl.ARRAY_BUFFER, 0, markerData.subarray(0, markerCount * 6))
  }

  const draw = (now: number) => {
    resize()
    writeRotation()
    gl.viewport(0, 0, canvas.width, canvas.height)
    gl.clear(gl.COLOR_BUFFER_BIT)
    const dpr = canvas.width / Math.max(1, canvas.clientWidth)
    // Land dots take about half the lattice spacing, which is ~0.0205 of
    // the radius, so they keep their look at any size.
    const landDot = Math.max(1.5, canvas.width / 2 * radiusShare * 0.0115)

    gl.useProgram(landProgram)
    gl.bindBuffer(gl.ARRAY_BUFFER, landBuffer)
    gl.enableVertexAttribArray(at.landPos)
    gl.vertexAttribPointer(at.landPos, 3, gl.FLOAT, false, 0, 0)
    gl.uniformMatrix3fv(at.landRot, false, rotation)
    gl.uniform1f(at.landSize, landDot)
    gl.uniform3fv(at.landColor, landColor)
    gl.drawArrays(gl.POINTS, 0, landCount)
    gl.disableVertexAttribArray(at.landPos)

    if (markerCount > 0) {
      gl.useProgram(markerProgram)
      gl.bindBuffer(gl.ARRAY_BUFFER, markerBuffer)
      gl.enableVertexAttribArray(at.markerPos)
      gl.enableVertexAttribArray(at.markerInfo)
      gl.vertexAttribPointer(at.markerPos, 3, gl.FLOAT, false, 24, 0)
      gl.vertexAttribPointer(at.markerInfo, 3, gl.FLOAT, false, 24, 12)
      gl.uniformMatrix3fv(at.markerRot, false, rotation)
      gl.uniform1f(at.markerTime, now)
      gl.uniform1f(at.markerPixel, dpr)
      gl.uniform3fv(at.markerColor, markColor)
      gl.uniform1f(at.markerPulse, reducedMotion.matches ? 0.5 : 0.5 + 0.5 * Math.sin(now * 2.6))
      gl.drawArrays(gl.POINTS, 0, markerCount)
      gl.disableVertexAttribArray(at.markerPos)
      gl.disableVertexAttribArray(at.markerInfo)
    }

    // Labels move by transform only, which the compositor handles.
    for (const label of labels) {
      const p = project(label.lat, label.lon)
      const opacity = Math.max(0, Math.min(1, (p.z - 0.3) * 4))
      label.el.style.opacity = String(opacity)
      if (opacity > 0) label.el.style.transform = `translate3d(${p.x.toFixed(1)}px, ${p.y.toFixed(1)}px, 0) translate(10px, -50%)`
    }
  }

  // Frames

  let visible = true
  let raf = 0
  let lastFrame = 0
  const moving = (now: number) =>
    dragging ||
    (!reducedMotion.matches && (Math.abs(spin) > 0.0001 || markers.some((m) => m.kind === 0))) ||
    now < lastPingEnd

  const frame = (time: number) => {
    raf = 0
    if (!visible || document.hidden) return
    if (time - lastFrame >= frameInterval || dragging) {
      const dt = Math.min(0.1, (time - (lastFrame || time)) / 1000)
      lastFrame = time
      if (!dragging && !reducedMotion.matches) {
        yaw += spin * dt
        // Drag inertia settles back into the slow spin.
        spin += (spinSpeed - spin) * Math.min(1, dt * 1.5)
      }
      draw(seconds())
    }
    if (moving(seconds())) raf = requestAnimationFrame(frame)
  }
  const wake = () => {
    if (raf === 0 && visible && !document.hidden) raf = requestAnimationFrame(frame)
  }
  const redraw = () => {
    draw(seconds())
    wake()
  }

  // Input: drag to turn the globe.

  const onDown = (event: PointerEvent) => {
    dragging = true
    lastX = event.clientX
    lastY = event.clientY
    lastMoveAt = performance.now()
    spin = 0
    canvas.setPointerCapture(event.pointerId)
    wake()
  }
  const onMove = (event: PointerEvent) => {
    if (!dragging) return
    const size = canvas.clientWidth * radiusShare
    const dx = (event.clientX - lastX) / size * 2
    const dy = (event.clientY - lastY) / size * 2
    const dt = Math.max(1, performance.now() - lastMoveAt) / 1000
    yaw += dx
    tilt = Math.max(-1.2, Math.min(1.2, tilt + dy))
    spin = Math.max(-3, Math.min(3, dx / dt))
    lastX = event.clientX
    lastY = event.clientY
    lastMoveAt = performance.now()
    centred = true
  }
  const onUp = () => {
    dragging = false
    if (performance.now() - lastMoveAt > 80) spin = 0
    wake()
  }
  canvas.addEventListener("pointerdown", onDown)
  canvas.addEventListener("pointermove", onMove)
  canvas.addEventListener("pointerup", onUp)
  canvas.addEventListener("pointercancel", onUp)

  const resizeObserver = new ResizeObserver(redraw)
  resizeObserver.observe(canvas)
  const intersection = new IntersectionObserver(([entry]) => {
    visible = entry?.isIntersecting ?? true
    wake()
  })
  intersection.observe(host)
  const scheme = matchMedia("(prefers-color-scheme: dark)")
  const onScheme = () => {
    readColors()
    redraw()
  }
  scheme.addEventListener("change", onScheme)
  reducedMotion.addEventListener("change", redraw)
  document.addEventListener("visibilitychange", wake)

  const update = (data: GlobeData) => {
    const now = seconds()
    const busiest = data.countries.find(([code]) => centreOf(code) !== undefined)
    // Face the busiest country the first time there is one.
    if (!centred && busiest !== undefined) {
      const [lat, lon] = centreOf(busiest[0])!
      yaw = -lon * radians
      tilt = Math.max(-0.6, Math.min(0.9, lat * radians * 0.8))
      centred = true
    }
    const dots: Array<Marker> = []
    for (const [code, visitors] of data.countries) {
      const centre = centreOf(code)
      if (centre === undefined) continue
      dots.push({ lat: centre[0], lon: centre[1], kind: 0, size: Math.min(46, 16 + 7 * Math.sqrt(visitors)), start: 0 })
    }
    // A batch of events arrives once a second; spread its rings over it,
    // each a little off its country's centre so they don't stack.
    const rings: Array<Marker> = []
    data.pings.forEach(([code], i) => {
      const centre = centreOf(code)
      if (centre === undefined) return
      rings.push({
        lat: centre[0] + (Math.random() - 0.5) * 3,
        lon: centre[1] + (Math.random() - 0.5) * 3,
        kind: 1,
        size: 64,
        start: now + (i / Math.max(1, data.pings.length)) * 0.9
      })
    })
    if (rings.length > 0) lastPingEnd = Math.max(lastPingEnd, now + 0.9 + pingLife)
    markers = [...dots, ...markers.filter((m) => m.kind === 1), ...rings]
    writeMarkers(now)

    labelLayer.replaceChildren()
    labels = data.countries
      .filter(([code]) => centreOf(code) !== undefined)
      .slice(0, maxLabels)
      .map(([code, visitors]) => {
        const [lat, lon] = centreOf(code)!
        const el = document.createElement("span")
        el.className =
          "absolute top-0 left-0 inline-flex items-center gap-1 rounded-full border border-line bg-surface/90 px-1.5 py-0.5 text-xs font-medium whitespace-nowrap text-ink shadow-card tabular-nums will-change-transform"
        el.title = `${countryName(code)}: ${visitors} ${visitors === 1 ? "visitor" : "visitors"}`
        el.textContent = `${flag(code)} ${visitors}`
        el.style.opacity = "0"
        labelLayer.append(el)
        return { el, lat, lon }
      })
    redraw()
  }

  redraw()

  return {
    update,
    destroy: () => {
      if (raf !== 0) cancelAnimationFrame(raf)
      resizeObserver.disconnect()
      intersection.disconnect()
      scheme.removeEventListener("change", onScheme)
      reducedMotion.removeEventListener("change", redraw)
      document.removeEventListener("visibilitychange", wake)
      gl.deleteBuffer(landBuffer)
      gl.deleteBuffer(markerBuffer)
      gl.deleteProgram(landProgram)
      gl.deleteProgram(markerProgram)
      gl.getExtension("WEBGL_lose_context")?.loseContext()
      host.replaceChildren()
    }
  }
}
