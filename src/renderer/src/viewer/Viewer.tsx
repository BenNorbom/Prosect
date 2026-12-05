import { forwardRef, Suspense, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Canvas, useFrame, useThree, type ThreeEvent } from '@react-three/fiber'
import { CameraControls, Html, useGLTF } from '@react-three/drei'
import * as THREE from 'three'
import { acceleratedRaycast, computeBoundsTree, disposeBoundsTree } from 'three-mesh-bvh'

// BVH-accelerated raycasting: hover/click picks and pin-visibility checks become ~100x cheaper.
;(THREE.BufferGeometry.prototype as any).computeBoundsTree = computeBoundsTree
;(THREE.BufferGeometry.prototype as any).disposeBoundsTree = disposeBoundsTree
THREE.Mesh.prototype.raycast = acceleratedRaycast
import { BOUNDS, MESHES, STRUCTURES, bboxOf, type MeshInfo, type Side, type V3 } from '../data/catalog'
import type { View } from '@shared/curriculum'
import { SYSTEMS, SYSTEM_BY_ID, colorOf, type System } from '@shared/systems'

const EAGER_BUNDLES = SYSTEMS.filter((s) => s.eager).map((s) => s.bundle)
/** thin structures that clicks snap to when they land on nothing selectable */
const THIN = new Set<System | undefined>(['nerve', 'artery', 'vein'])

/**
 * normal/dim/ghost/hidden: visibility styles. highlight: static yellow; pulse: breathing yellow;
 * enter: fades in (then pulses); exit: fades out then hides (dissection); select: blue;
 * origin/insertion: green/purple bone tints for attachments (-see: the same, see-through, when the bone covers the
 * structure being taught); good/bad: answer feedback.
 */
export type StyleMode =
  | 'normal'
  | 'dim'
  | 'ghost'
  | 'highlight'
  | 'pulse'
  | 'enter'
  | 'exit'
  | 'select'
  | 'origin'
  | 'insertion'
  | 'origin-see'
  | 'insertion-see'
  | 'good'
  | 'bad'
  | 'hidden'
export type StyleFn = (file: string, info: MeshInfo) => StyleMode

export interface Pin {
  id: string
  position: V3
  content: ReactNode
}

/** A screen rectangle (canvas pixels) covered by interface: no pin or pin label goes there. */
export interface ScreenRect {
  x: number
  y: number
  w: number
  h: number
}

/**
 * Where one pin goes. `pos` is the marked point on the structure's visible surface. `badge` is the
 * numbered badge's offset from it in screen pixels: [0, 0] when the structure is big enough on screen
 * for the badge to sit on it with the structure visible all round; otherwise the badge sits off to
 * the side on a leader line ending in a small dot on the structure.
 */
export interface PinSpot {
  id: string
  side: Side
  pos: V3
  badge: [number, number]
  /** px from the marked point to the nearest edge of the structure's visible region */
  clearance: number
}

export interface ViewerHandle {
  /** resolves once models are loaded and camera controls exist */
  whenReady(): Promise<void>
  focus(files: string[], view?: View, animate?: boolean, pad?: number): Promise<void>
  /** pick a view (preferred first) from which the target is actually visible */
  bestView(files: string[], preferred: View): View
  /** the standard view in which the largest share of `files`' surface is directly visible (leaves the camera moved) */
  mostExposedView(files: string[], pad?: number): { view: View; exposed: number }
  reset(animate?: boolean): Promise<void>
  /** a point on each target mesh that is visible from the current camera (falls back to the stored anchor) */
  visibleAnchors(files: string[], minSep?: number): Record<string, { pos: V3; visible: boolean }>
  /** for pin questions: picks the standard view (framing `frame`) where most groups have a visible,
   *  non-overlapping spot; leaves the camera there. One anchor per group, in order. */
  pinAnchors(frame: string[], groups: string[][], preferred: View): { view: View; anchors: { pos: V3; visible: boolean; file: string }[] }
  /** for pin-labelling rounds: chooses the camera and up to `max` of `ids` (in order of preference)
   *  that can each be marked unambiguously, and where; leaves the camera there. */
  pinLayout(frame: string[], ids: string[], preferred: View, max: number, avoid: ScreenRect[]): { view: View; spots: PinSpot[] }
  /** fraction of each group's surface visible from the camera, and what hides the rest */
  exposure(groups: Record<string, string[]>, samples?: number): Record<string, { exposed: number; occluder?: string; occludedBy: number }>
  /** structures to make see-through so that `files` can be seen from the current camera: whatever hides at
   *  least `minShare` of their surface, peeling up to `layers` layers (a muscle under two others needs both) */
  seeThrough(files: string[], minShare?: number, layers?: number): string[]
}

interface Props {
  styleFn: StyleFn
  styleKey: string | number
  onPick?: (file: string | null) => void
  onHover?: (file: string | null) => void
  pins?: Pin[]
  /** body systems this view needs; bones + muscles always load, others load on first request */
  systems?: System[]
  children?: ReactNode
}

const COLORS = {
  highlight: new THREE.Color('#ffc93c'),
  select: new THREE.Color('#5aa9ff'),
  good: new THREE.Color('#3ecf8e'),
  bad: new THREE.Color('#ff6b6b'),
  gray: new THREE.Color('#6d717a'),
  origin: new THREE.Color('#4cc38a'),
  insertion: new THREE.Color('#a77bf3')
}

const VIEW_DIR: Record<View, V3> = {
  anterior: [0, 0.05, 1],
  posterior: [0, 0.05, -1],
  left: [1, 0.05, 0], // patient's left side faces +X
  right: [-1, 0.05, 0],
  superior: [0, 1, 0.25],
  inferior: [0, -1, 0.25]
}

interface Shared {
  registry: React.MutableRefObject<Map<string, THREE.Mesh>>
  anims: React.MutableRefObject<Map<string, { from: number; to: number; t0: number; dur: number; hideAfter: boolean }>>
  pulses: React.MutableRefObject<Set<string>>
  hovered: React.MutableRefObject<string | null>
}

const BASE_COLOR = new Map<string, THREE.Color>()
function baseColor(info: MeshInfo): THREE.Color {
  let c = BASE_COLOR.get(info.structureId)
  if (!c) {
    c = new THREE.Color(colorOf(info.system, STRUCTURES[info.structureId]?.name ?? ''))
    // Neighbouring muscles (and bones) share one system colour, which hides where one ends and the next
    // begins. A small fixed per-structure lightness shift makes boundaries visible without encoding anything.
    const spread = info.system === 'muscle' ? 0.26 : info.system === 'bone' ? 0.1 : 0
    if (spread) {
      let h = 2166136261
      for (let i = 0; i < info.structureId.length; i++) h = Math.imul(h ^ info.structureId.charCodeAt(i), 16777619)
      const hsl = { h: 0, s: 0, l: 0 }
      c.getHSL(hsl)
      c.setHSL(hsl.h, hsl.s, Math.min(0.9, Math.max(0.1, hsl.l + (((h >>> 0) % 1000) / 999 - 0.5) * spread)))
    }
    BASE_COLOR.set(info.structureId, c)
  }
  return c
}

function applyStyle(file: string, mesh: THREE.Mesh, mode: StyleMode, sh: Shared) {
  const info = MESHES[file]
  const prev: StyleMode | undefined = mesh.userData.mode
  mesh.userData.mode = mode
  const mat = mesh.material as THREE.MeshStandardMaterial
  const base = baseColor(info)
  const wasShown = prev !== undefined && prev !== 'hidden' && prev !== 'exit'
  sh.pulses.current.delete(file)
  mesh.visible = mode !== 'hidden' && !(mode === 'exit' && !wasShown && !sh.anims.current.has(file))
  const see = mode === 'ghost' || mode === 'origin-see' || mode === 'insertion-see'
  mesh.userData.pickable = mode !== 'hidden' && mode !== 'exit' && !see
  mat.transparent = see
  mat.opacity = mode === 'ghost' ? 0.1 : see ? 0.4 : 1
  mat.depthWrite = !see
  mat.emissive.setRGB(0, 0, 0)
  switch (mode) {
    case 'dim':
      mat.color.copy(base).lerp(COLORS.gray, 0.55)
      break
    case 'highlight':
    case 'pulse':
    case 'enter':
      mat.color.copy(COLORS.highlight)
      mat.emissive.copy(COLORS.highlight).multiplyScalar(0.25)
      if (mode !== 'highlight') sh.pulses.current.add(file)
      break
    case 'select':
      mat.color.copy(COLORS.select)
      mat.emissive.copy(COLORS.select).multiplyScalar(0.2)
      break
    case 'origin':
    case 'origin-see':
      mat.color.copy(COLORS.origin)
      mat.emissive.copy(COLORS.origin).multiplyScalar(0.15)
      break
    case 'insertion':
    case 'insertion-see':
      mat.color.copy(COLORS.insertion)
      mat.emissive.copy(COLORS.insertion).multiplyScalar(0.15)
      break
    case 'good':
      mat.color.copy(COLORS.good)
      break
    case 'bad':
      mat.color.copy(COLORS.bad)
      break
    default:
      mat.color.copy(base)
  }
  // fade in newly revealed structures; fade out removed ones (dissection)
  if (mode === 'enter' && !wasShown) sh.anims.current.set(file, { from: 0, to: 1, t0: performance.now(), dur: 900, hideAfter: false })
  if (mode === 'exit' && wasShown) sh.anims.current.set(file, { from: 1, to: 0, t0: performance.now(), dur: 700, hideAfter: true })
  const a = sh.anims.current.get(file)
  if (a) {
    mat.transparent = true
    mat.opacity = a.from
  }
  mesh.userData.baseEmissive = mat.emissive.clone()
}

/** One body-system GLB. Suspends while loading; styles only its own meshes. */
function Bundle({ bundle, styleFn, styleKey, sh, onLoaded }: { bundle: string; styleFn: StyleFn; styleKey: string | number; sh: Shared; onLoaded: (b: string) => void }) {
  // The phone build caches models offline; a content-hash query makes changed models new URLs.
  const rev = import.meta.env.VITE_MODELS_REV
  const gltf = useGLTF(`./models/${bundle}.glb${rev ? `?v=${rev}` : ''}`, false, true)
  const files = useMemo(() => {
    const out: [string, THREE.Mesh][] = []
    gltf.scene.traverse((o) => {
      const mesh = o as THREE.Mesh
      if (!mesh.isMesh) return
      const file = mesh.name || mesh.parent?.name || ''
      const info = MESHES[file]
      if (!info) return
      mesh.userData.file = file
      if (!(mesh.geometry as any).boundsTree) (mesh.geometry as any).computeBoundsTree()
      mesh.material = new THREE.MeshStandardMaterial({
        color: baseColor(info),
        roughness: SYSTEM_BY_ID[info.system].roughness,
        metalness: 0,
        side: THREE.DoubleSide
      })
      sh.registry.current.set(file, mesh)
      out.push([file, mesh])
    })
    return out
  }, [gltf.scene, sh])
  useLayoutEffect(() => {
    for (const [file, mesh] of files) applyStyle(file, mesh, styleFn(file, MESHES[file]), sh)
    sh.hovered.current = null
  }, [styleFn, styleKey, files, sh])
  useEffect(() => onLoaded(bundle), [bundle, onLoaded])
  return <primitive object={gltf.scene} />
}

function Models({ styleFn, styleKey, onPick, onHover, registry, bundles, onLoaded }: Props & { registry: React.MutableRefObject<Map<string, THREE.Mesh>>; bundles: string[]; onLoaded: (b: string) => void }) {
  const hovered = useRef<string | null>(null)
  // fades: file -> animation; pulses: files whose highlight breathes
  const anims = useRef(new Map<string, { from: number; to: number; t0: number; dur: number; hideAfter: boolean }>())
  const pulses = useRef(new Set<string>())
  const sh = useMemo<Shared>(() => ({ registry, anims, pulses, hovered }), [registry])
  const { camera, gl } = useThree()
  const snapRay = useMemo(() => new THREE.Raycaster(), [])
  const downAt = useRef<{ x: number; y: number } | null>(null)
  useEffect(() => {
    const el = gl.domElement
    const down = (e: PointerEvent) => (downAt.current = { x: e.clientX, y: e.clientY })
    el.addEventListener('pointerdown', down)
    return () => el.removeEventListener('pointerdown', down)
  }, [gl])

  /**
   * Nerves and small vessels are only a few pixels wide on screen. When a click lands on nothing
   * selectable (background, or a see-through context bone), look in a small ring around the pointer and
   * take the nearest nerve/artery/vein there. A click directly on any selectable structure is unchanged.
   */
  const snapThin = (clientX: number, clientY: number, touch: boolean): string | null => {
    const rect = gl.domElement.getBoundingClientRect()
    const pickable = [...registry.current.values()].filter((m) => m.visible && m.userData.pickable)
    const ndc = new THREE.Vector2()
    // rings from 1 px outward, so the NEAREST thin structure wins (median and ulnar nerves run side by side)
    for (const r of touch ? [2, 4, 6, 8, 11, 14, 17, 20] : [1, 2, 3, 4, 6, 8, 10, 12]) {
      for (let k = 0; k < 12; k++) {
        const t = (k * Math.PI) / 6
        ndc.set(((clientX + r * Math.cos(t) - rect.left) / rect.width) * 2 - 1, -((clientY + r * Math.sin(t) - rect.top) / rect.height) * 2 + 1)
        snapRay.setFromCamera(ndc, camera)
        const hit = snapRay.intersectObjects(pickable, false)[0]
        const file = hit?.object.userData.file as string | undefined
        if (file && THIN.has(MESHES[file]?.system)) return file
      }
    }
    return null
  }
  const isDrag = (x: number, y: number) => !!downAt.current && Math.hypot(x - downAt.current.x, y - downAt.current.y) > 5

  useFrame(() => {
    const now = performance.now()
    for (const [file, a] of anims.current) {
      const mesh = registry.current.get(file)
      if (!mesh) continue
      const mat = mesh.material as THREE.MeshStandardMaterial
      const k = Math.min(1, (now - a.t0) / a.dur)
      const e = k * k * (3 - 2 * k)
      mat.opacity = a.from + (a.to - a.from) * e
      mat.transparent = true
      if (k >= 1) {
        anims.current.delete(file)
        if (a.hideAfter) mesh.visible = false
        mat.transparent = false
        mat.opacity = 1
      }
    }
    if (pulses.current.size) {
      const s = 0.18 + 0.17 * Math.sin(now / 260)
      for (const file of pulses.current) {
        const mesh = registry.current.get(file)
        if (mesh) (mesh.material as THREE.MeshStandardMaterial).emissive.copy(COLORS.highlight).multiplyScalar(s)
      }
    }
  })

  const pickFrom = (e: ThreeEvent<PointerEvent | MouseEvent>, snap = false) => {
    const hit = e.intersections.find((i) => i.object.visible && i.object.userData.pickable)
    const file = (hit?.object.userData.file as string | undefined) ?? null
    if (file || !snap) return file
    return snapThin(e.nativeEvent.clientX, e.nativeEvent.clientY, (e.nativeEvent as PointerEvent).pointerType === 'touch')
  }

  const setHover = (file: string | null) => {
    if (hovered.current === file) return
    const prev = hovered.current && registry.current.get(hovered.current)
    if (prev) (prev.material as THREE.MeshStandardMaterial).emissive.copy(prev.userData.baseEmissive)
    hovered.current = file
    const cur = file && registry.current.get(file)
    if (cur) (cur.material as THREE.MeshStandardMaterial).emissive.add(new THREE.Color('#2a2a2a'))
    onHover?.(file)
  }

  return (
    <group
      onPointerMove={
        onHover
          ? (e) => {
              e.stopPropagation()
              setHover(pickFrom(e))
            }
          : undefined
      }
      onPointerOut={onHover ? () => setHover(null) : undefined}
      onClick={(e) => {
        if (!onPick || e.delta > 5) return
        e.stopPropagation()
        onPick(pickFrom(e, true))
      }}
      onPointerMissed={(e) => {
        // click on empty background (no mesh at all under the pointer): only a nearby thin structure counts
        if (!onPick || isDrag(e.clientX, e.clientY)) return
        const file = snapThin(e.clientX, e.clientY, (e as PointerEvent).pointerType === 'touch')
        if (file) onPick(file)
      }}
    >
      {/* eager bundles suspend the whole scene (first paint); lazy ones load in the background */}
      {EAGER_BUNDLES.map((b) => (
        <Bundle key={b} bundle={b} styleFn={styleFn} styleKey={styleKey} sh={sh} onLoaded={onLoaded} />
      ))}
      {bundles
        .filter((b) => !EAGER_BUNDLES.includes(b))
        .map((b) => (
          <Suspense key={b} fallback={null}>
            <Bundle bundle={b} styleFn={styleFn} styleKey={styleKey} sh={sh} onLoaded={onLoaded} />
          </Suspense>
        ))}
    </group>
  )
}

// ---- pin layout ---------------------------------------------------------------------------------
/** Badge radius (px, from styles.css .pin .dot) and the clearances a marked point needs. */
const BADGE_R = 13
/** the badge sits on the structure when the structure surrounds it by at least this much (6 px all round) */
const ON_TARGET_CLEAR = BADGE_R + 6
/** the leader line's end dot (radius 4 incl. outline) must sit well inside the structure: at least 3 px of it shows all round the dot, so a dot never marks a sliver */
const MIN_CLEAR = 8 // 1 px over the 7 px e2e/pins.spec.ts checks: the distance map is approximate
/** marks keep this far (px) inside the canvas: a dot at the very edge has no surroundings to read it by */
const EDGE_MARGIN = 36
const BADGE_GAP = 2 * BADGE_R + 8

/**
 * Distance (px) from every pixel to the nearest pixel showing something else (another structure,
 * background, interface or the canvas edge): the chamfer distance transform of the label image.
 */
function clearanceMap(label: Int32Array, w: number, h: number): Float32Array {
  const d = new Float32Array(w * h)
  const D = Math.SQRT2
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++) {
      const i = y * w + x
      const l = label[i]
      const edge =
        l <= 0 || x === 0 || y === 0 || x === w - 1 || y === h - 1 || label[i - 1] !== l || label[i + 1] !== l || label[i - w] !== l || label[i + w] !== l
      d[i] = edge ? 0.5 : 1e9
    }
  for (let y = 1; y < h; y++)
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x
      if (d[i] < 1) continue
      d[i] = Math.min(d[i], d[i - 1] + 1, d[i - w] + 1, d[i - w - 1] + D, d[i - w + 1] + D)
    }
  for (let y = h - 2; y >= 0; y--)
    for (let x = w - 2; x >= 1; x--) {
      const i = y * w + x
      if (d[i] < 1) continue
      d[i] = Math.min(d[i], d[i + 1] + 1, d[i + w] + 1, d[i + w + 1] + D, d[i + w - 1] + D)
    }
  return d
}

function Rig({ handleRef, registry, pending }: { handleRef: React.Ref<ViewerHandle>; registry: React.MutableRefObject<Map<string, THREE.Mesh>>; pending: React.MutableRefObject<() => boolean> }) {
  const controls = useRef<CameraControls>(null)
  const { camera, scene, size, gl } = useThree()

  /**
   * What the learner sees at every pixel, exactly: renders each selectable structure (one id per
   * structure and side, part meshes together) in a flat id colour off screen and reads it back.
   * See-through and hidden meshes are left out, as they can't be clicked or pinned.
   */
  const idImage = (unitOf: (file: string) => number) => {
    const w = Math.max(1, Math.floor(size.width))
    const h = Math.max(1, Math.floor(size.height))
    const rt = new THREE.WebGLRenderTarget(w, h, { samples: 0, depthBuffer: true })
    const swapped: [THREE.Mesh, THREE.Material | THREE.Material[]][] = []
    const hidden: THREE.Mesh[] = []
    const mats = new Map<number, THREE.MeshBasicMaterial>()
    for (const [file, mesh] of registry.current) {
      if (!mesh.visible) continue
      if (!mesh.userData.pickable) {
        mesh.visible = false
        hidden.push(mesh)
        continue
      }
      const id = unitOf(file)
      let m = mats.get(id)
      if (!m) {
        m = new THREE.MeshBasicMaterial({ side: THREE.DoubleSide, toneMapped: false })
        m.color.setRGB(((id >> 16) & 255) / 255, ((id >> 8) & 255) / 255, (id & 255) / 255, THREE.LinearSRGBColorSpace)
        mats.set(id, m)
      }
      swapped.push([mesh, mesh.material])
      mesh.material = m
    }
    const background = scene.background
    const clear = gl.getClearColor(new THREE.Color())
    const alpha = gl.getClearAlpha()
    const target = gl.getRenderTarget()
    const buf = new Uint8Array(w * h * 4)
    try {
      scene.background = null
      gl.setClearColor(0x000000, 0)
      gl.setRenderTarget(rt)
      gl.clear()
      gl.render(scene, camera)
      gl.readRenderTargetPixels(rt, 0, 0, w, h, buf)
    } finally {
      gl.setRenderTarget(target)
      gl.setClearColor(clear, alpha)
      scene.background = background
      for (const [mesh, mat] of swapped) mesh.material = mat
      for (const mesh of hidden) mesh.visible = true
      rt.dispose()
      mats.forEach((m) => m.dispose())
    }
    const label = new Int32Array(w * h)
    for (let y = 0; y < h; y++)
      for (let x = 0; x < w; x++) {
        const i = ((h - 1 - y) * w + x) * 4 // read back bottom-up
        label[y * w + x] = (buf[i] << 16) | (buf[i + 1] << 8) | buf[i + 2]
      }
    return { w, h, label }
  }

  /**
   * Pins for `ids` (preference order) from the current camera. Every pinned structure is marked at the
   * point of its visible region farthest from any edge, so the mark is unmistakably inside it:
   *  - big enough (>= ON_TARGET_CLEAR px all round): the numbered badge sits right there;
   *  - narrower (>= MIN_CLEAR px): a small dot marks it and the badge sits off to the side on a leader
   *    line, over empty space where possible, never over another pin, its mark or the interface;
   *  - otherwise (hidden, or a sliver): not pinned from this camera.
   * A paired structure is marked on whichever side shows it best.
   */
  const layoutPins = (ids: string[], max: number, avoid: ScreenRect[], unitOf: (file: string) => number, unitStructure: string[], unitSide: Side[]) => {
    const { w, h, label } = idImage(unitOf)
    for (const r of avoid)
      for (let y = Math.max(0, Math.floor(r.y)); y < Math.min(h, Math.ceil(r.y + r.h)); y++)
        for (let x = Math.max(0, Math.floor(r.x)); x < Math.min(w, Math.ceil(r.x + r.w)); x++) label[y * w + x] = -1
    const d = clearanceMap(label, w, h)
    const ndc = new THREE.Vector2()
    const blockers = [...registry.current.values()].filter((m) => m.visible && m.userData.pickable)
    const castAt = (x: number, y: number) => {
      ndc.set((x / w) * 2 - 1, -(y / h) * 2 + 1)
      raycaster.setFromCamera(ndc, camera)
      return raycaster.intersectObjects(blockers, false)[0]
    }
    /**
     * Seen through a gap: most of what surrounds the visible patch lies well in front of it (pectoralis
     * major between the ribs from behind, subscapularis past the ribcage from the front). The patch can be
     * clicked, but it isn't a recognisable view of the structure, so it gets no pin.
     */
    const throughGap = (x: number, y: number, clear: number) => {
      const own = castAt(x, y)
      if (!own) return true
      // a direction counts if, at any of three distances, something lies well in front: a long gap between two
      // ribs is closed off along its length too (by the spine, the scapula), not just above and below
      let nearer = 0
      for (let k = 0; k < 16; k++) {
        const t = (k * Math.PI) / 8
        for (const r of [clear + 6, clear + 20, clear + 40]) {
          const hit = castAt(x + r * Math.cos(t), y + r * Math.sin(t))
          if (hit && own.distance - hit.distance > 0.02) {
            nearer++
            break
          }
        }
      }
      return nearer >= 12
    }
    // candidate marks per structure: ridge points of the clearance map (local maxima), most interior first
    const want = new Set(ids)
    const ridges = new Map<string, { i: number; d: number; unit: number }[]>()
    for (let y = EDGE_MARGIN; y < h - EDGE_MARGIN; y++)
      for (let x = EDGE_MARGIN; x < w - EDGE_MARGIN; x++) {
        const i = y * w + x
        const u = label[i]
        const di = d[i]
        if (u <= 0 || di < MIN_CLEAR) continue
        const sid = unitStructure[u]
        if (!sid || !want.has(sid)) continue
        if (di < d[i - 1] || di < d[i + 1] || di < d[i - w] || di < d[i + w] || di < d[i - w - 1] || di < d[i - w + 1] || di < d[i + w - 1] || di < d[i + w + 1]) continue
        let list = ridges.get(sid)
        if (!list) ridges.set(sid, (list = []))
        list.push({ i, d: di, unit: u })
      }
    // the most interior mark of every structure (best side) that isn't a glimpse through a gap
    const best = new Map<string, { i: number; d: number; unit: number }>()
    for (const [sid, list] of ridges) {
      list.sort((a, b) => b.d - a.d)
      const tried: { x: number; y: number; d: number }[] = []
      for (const c of list) {
        if (tried.length >= 6) break
        const x = (c.i % w) + 0.5
        const y = Math.floor(c.i / w) + 0.5
        // try separate patches, not neighbouring pixels of the same one
        if (tried.some((t) => Math.hypot(t.x - x, t.y - y) < t.d + c.d)) continue
        tried.push({ x, y, d: c.d })
        if (!throughGap(x, y, c.d)) {
          best.set(sid, c)
          break
        }
      }
    }
    const chosen = ids.filter((id) => best.has(id)).slice(0, max)
    const pinnedUnits = new Set(chosen.map((id) => best.get(id)!.unit))
    const blockedAt = (x: number, y: number) => x < 0 || y < 0 || x >= w || y >= h || label[Math.floor(y) * w + Math.floor(x)] === -1
    const labelAt = (x: number, y: number) => label[Math.floor(y) * w + Math.floor(x)]
    const spots: (PinSpot & { px: [number, number] })[] = []
    // big structures first (badge on the structure), then the leader-line ones around them
    const order = chosen.slice().sort((a, b) => best.get(b)!.d - best.get(a)!.d)
    const badges: [number, number][] = []
    const marks: [number, number][] = []
    const placements: { id: string; x: number; y: number; bx: number; by: number; b: { i: number; d: number; unit: number } }[] = []
    for (const id of order) {
      const b = best.get(id)!
      const x = (b.i % w) + 0.5
      const y = Math.floor(b.i / w) + 0.5
      if (b.d >= ON_TARGET_CLEAR) {
        placements.push({ id, x, y, bx: x, by: y, b })
        badges.push([x, y])
        marks.push([x, y])
        continue
      }
      // two dots close together (at a branching) leave it unclear which branch each one means
      if (marks.some(([mx, my]) => Math.hypot(mx - x, my - y) < 40)) continue
      // leader line: try badge spots around the mark, nearer and over empty space preferred
      let pick: { bx: number; by: number; score: number } | null = null
      for (const dist of [46, 62, 80, 100])
        for (let k = 0; k < 16; k++) {
          const t = (k * Math.PI) / 8
          const bx = x + dist * Math.cos(t)
          const by = y + dist * Math.sin(t)
          if (bx < BADGE_R + 4 || by < BADGE_R + 4 || bx > w - BADGE_R - 4 || by > h - BADGE_R - 4) continue
          if (badges.some(([ox, oy]) => Math.hypot(ox - bx, oy - by) < BADGE_GAP)) continue
          if ([...marks, [x, y]].some(([mx, my]) => Math.hypot(mx - bx, my - by) < BADGE_R + 10)) continue
          // the line must not run under another badge
          let lineClear = true
          for (let s = 0.15; s <= 0.85 && lineClear; s += 0.1) {
            const lx = x + (bx - x) * s
            const ly = y + (by - y) * s
            if (badges.some(([ox, oy]) => Math.hypot(ox - lx, oy - ly) < BADGE_R + 3)) lineClear = false
          }
          if (!lineClear) continue
          let score = -dist / 30
          let ok = true
          for (let r = 0; r <= BADGE_R + 2 && ok; r += (BADGE_R + 2) / 2)
            for (let a = 0; a < (r ? 8 : 1); a++) {
              const sx = bx + r * Math.cos((a * Math.PI) / 4)
              const sy = by + r * Math.sin((a * Math.PI) / 4)
              if (blockedAt(sx, sy)) {
                ok = false
                break
              }
              const l = labelAt(sx, sy)
              score += l === 0 ? 2 : pinnedUnits.has(l) ? -3 : 0.5
            }
          if (ok && (!pick || score > pick.score)) pick = { bx, by, score }
        }
      if (!pick) continue
      placements.push({ id, x, y, bx: pick.bx, by: pick.by, b })
      badges.push([pick.bx, pick.by])
      marks.push([x, y])
    }
    for (const p of placements) {
      const hit = castAt(p.x, p.y)
      const file = hit?.object.userData.file as string | undefined
      if (!hit || !file || unitOf(file) !== p.b.unit) continue // can't happen: the id image and the ray agree
      spots.push({
        id: p.id,
        side: unitSide[p.b.unit],
        pos: [hit.point.x, hit.point.y, hit.point.z],
        badge: [Math.round(p.bx - p.x), Math.round(p.by - p.y)],
        clearance: Math.round(p.b.d * 10) / 10,
        px: [p.bx, p.by],
      })
    }
    // number the pins in reading order: rows top to bottom, left to right within a row
    spots.sort((a, b) => (Math.abs(a.px[1] - b.px[1]) < 40 ? a.px[0] - b.px[0] : a.px[1] - b.px[1]))
    return spots.map(({ px: _px, ...s }) => s)
  }
  const raycaster = useMemo(() => new THREE.Raycaster(), [])

  const focus = async (files: string[], view: View = 'anterior', animate = true, pad = 1.08) => {
    if (files.length === 0) return
    const { center, radius } = bboxOf(files)
    await focusBox(center, radius, view, animate, pad)
  }
  const focusBox = async (center: V3, radius: number, view: View, animate: boolean, pad: number) => {
    const c = controls.current
    if (!c) return
    const fov = ((camera as THREE.PerspectiveCamera).fov * Math.PI) / 180
    const dist = Math.max(0.07, (radius / Math.sin(fov / 2)) * pad) // close enough for a 2 cm muscle (vocalis) to fill the view
    const d = new THREE.Vector3(...VIEW_DIR[view]).normalize()
    await c.setLookAt(center[0] + d.x * dist, center[1] + d.y * dist, center[2] + d.z * dist, center[0], center[1], center[2], animate)
  }

  /** visible anchor per file; anchors in one call keep >= minSep metres apart, and >= minPx apart on
   *  screen (points far apart in depth can project onto each other), so pins never overlap */
  const anchors = (files: string[], minSep = 0.03, minPx = 30) => {
    const res = groupAnchors(
      files.map((f) => [f]),
      minSep,
      minPx
    )
    return Object.fromEntries(files.map((f, i) => [f, res[i]]))
  }

  /**
   * One visible anchor per group of meshes, placed in the visual middle of what the learner sees:
   *  1. sample every mesh's surface and keep the points directly visible from the camera (all part meshes
   *     of a structure on one side count as one region);
   *  2. place the smallest visible structures first (fewest good spots), larger ones adapt around them;
   *     a paired structure goes on whichever side shows a fair share of surface and is least crowded;
   *  3. candidates are ordered by distance from the 2D centre of the visible region on screen, and the
   *     first that sits well inside the silhouette (rays through 8 surrounding pixels also hit this structure)
   *     and keeps clear of earlier pins (>= minSep metres, >= minPx pixels) wins.
   * Falls back to the most interior free candidate, then to any visible one, so a visible structure
   * always gets a pin on its own surface. `quick` only tests visibility (used when choosing a view).
   */
  const groupAnchors = (groups: string[][], minSep = 0.03, minPx = 30, quick = false) => {
    const out: { pos: V3; visible: boolean; file: string }[] = []
    const chosen: THREE.Vector3[] = []
    const chosenPx: THREE.Vector2[] = []
    const toPx = (v: THREE.Vector3) => {
      const c = v.clone().project(camera)
      return new THREE.Vector2(((c.x + 1) / 2) * size.width, ((1 - c.y) / 2) * size.height)
    }
    const blockers = [...registry.current.values()].filter((m) => m.visible && m.userData.pickable)
    const camPos = camera.getWorldPosition(new THREE.Vector3())
    const ndc = new THREE.Vector2()
    /** first pickable mesh under a screen pixel */
    const atPixel = (px: number, py: number) => {
      ndc.set((px / size.width) * 2 - 1, -(py / size.height) * 2 + 1)
      raycaster.setFromCamera(ndc, camera)
      return raycaster.intersectObjects(blockers, false)[0]?.object
    }
    type Pt = { p: THREE.Vector3; px: THREE.Vector2 }
    // one unit per side: a structure split into part meshes (deltoid: clavicular/acromial/spinal) is centred as a whole
    type Vis = { file: string; files: Set<string>; pts: Pt[] }
    // 1. visible surface samples for every mesh of every group
    const vis: Vis[][] = groups.map((group) => {
      out.push({ pos: MESHES[group[0]].anchor, visible: false, file: group[0] })
      const res: Vis[] = []
      const unitOf = new Map<string, Vis>()
      for (const file of group) {
        const mesh = registry.current.get(file)
        if (!mesh || !mesh.visible) continue
        const pos = mesh.geometry.getAttribute('position')
        mesh.updateWorldMatrix(true, false)
        const step = Math.max(1, Math.floor(pos.count / 300))
        const pts: Pt[] = []
        for (let i = 0; i < pos.count; i += step) {
          const v = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld)
          raycaster.set(camPos, v.clone().sub(camPos).normalize())
          const hit = raycaster.intersectObjects(blockers, false)[0]
          if (!hit || hit.object !== mesh) continue
          const px = toPx(hit.point)
          if (px.x < 0 || px.y < 0 || px.x > size.width || px.y > size.height) continue
          pts.push({ p: hit.point.clone(), px })
          if (quick) break // visibility test only: the first visible point is enough
        }
        const side = MESHES[file]?.side ?? 'mid'
        let u = unitOf.get(side)
        if (!u) { u = { file, files: new Set(), pts: [] }; unitOf.set(side, u) }
        u.files.add(file)
        if (pts.length > 0 && !u.pts.length) u.file = file
        u.pts.push(...pts)
        if (quick && pts.length) break
      }
      for (const u of unitOf.values()) if (u.pts.length) res.push(u)
      return res
    })
    if (quick) {
      vis.forEach((res, gi) => {
        if (res.length) out[gi] = { pos: [res[0].pts[0].p.x, res[0].pts[0].p.y, res[0].pts[0].p.z], visible: true, file: res[0].file }
      })
      return out
    }
    const centreOf = (pts: Pt[]) => pts.reduce((c, q) => c.add(q.px), new THREE.Vector2()).divideScalar(pts.length)
    const crowd = (px: THREE.Vector2) => (chosenPx.length ? Math.min(...chosenPx.map((c) => c.distanceTo(px))) : Infinity)
    // 2. smallest visible structures first: they have the fewest good spots, big ones adapt around them
    const order = vis.map((res, gi) => ({ gi, n: Math.max(0, ...res.map((r) => r.pts.length)) })).filter((x) => x.n > 0).sort((x, y) => x.n - y.n)
    for (const { gi } of order) {
      const res = vis[gi]
      // a paired structure may be pinned on either side: among sides showing a fair share of surface,
      // use the one whose visible centre is least crowded by pins already placed
      const most = Math.max(...res.map((r) => r.pts.length))
      const best = res
        .filter((r) => r.pts.length >= 0.5 * most)
        .map((r) => ({ r, room: crowd(centreOf(r.pts)) }))
        .sort((x, y) => y.room - x.room || y.r.pts.length - x.r.pts.length)[0].r
      // 3. candidates by distance from the 2D centre of the visible region; must be interior and clear of other pins
      const centre = centreOf(best.pts)
      let ext = 0
      for (const q of best.pts) ext = Math.max(ext, q.px.distanceTo(centre))
      const cand = best.pts.slice().sort((x, y) => x.px.distanceToSquared(centre) - y.px.distanceToSquared(centre))
      const r = Math.max(4, Math.min(14, ext * 0.3))
      const interior = (px: THREE.Vector2) => {
        let n = 0
        for (let k = 0; k < 8; k++) {
          const t = (k * Math.PI) / 4
          if (best.files.has(atPixel(px.x + r * Math.cos(t), px.y + r * Math.sin(t))?.userData.file)) n++
        }
        return n
      }
      const free = (q: Pt) => !chosen.some((c) => c.distanceTo(q.p) < minSep) && !chosenPx.some((c) => c.distanceTo(q.px) < minPx)
      let pick: Pt | null = null
      let fallback: { q: Pt; n: number } | null = null
      for (const q of cand.slice(0, 60)) {
        if (!free(q)) continue
        const n = interior(q.px)
        if (n === 8) { pick = q; break }
        if (!fallback || n > fallback.n) fallback = { q, n }
      }
      pick ??= fallback?.q ?? cand.find(free) ?? null
      if (!pick) continue
      chosen.push(pick.p)
      chosenPx.push(pick.px)
      out[gi] = { pos: [pick.p.x, pick.p.y, pick.p.z], visible: true, file: best.file }
    }
    raycaster.far = Infinity
    return out
  }

  /** first standard view (preferred first) from which some part of `files` is directly visible; null if none */
  const findView = (files: string[], preferred: View, pad = 2.2, anyPart = true): View | null => {
    if (!controls.current || files.length === 0) return null
    const order: View[] = [preferred, ...(['anterior', 'posterior', 'left', 'right', 'superior', 'inferior'] as View[]).filter((v) => v !== preferred)]
    const bySize = files.slice().sort((a, b) => MESHES[b].nv - MESHES[a].nv)
    for (const v of order) {
      jumpTo(files, v, pad)
      if (groupAnchors([anyPart ? bySize : bySize.slice(0, 1)], 0.03, 30, true)[0].visible) return v
    }
    return null
  }

  /** jump (no animation) to a standard view and bring the camera matrices up to date */
  const jumpTo = (files: string[], v: View, pad?: number) => {
    focus(files, v, false, pad)
    controls.current?.update(0)
    camera.updateMatrixWorld()
  }

  ;(window as any).__avView = { anchors, focus, controls }
  useImperativeHandle(handleRef, () => ({
    whenReady: async () => {
      // waits for the camera, the eager bundles and every bundle the current mode asked for
      for (let i = 0; i < 1200 && !(controls.current && registry.current.size > 0 && !pending.current()); i++) await new Promise((r) => setTimeout(r, 50))
      await new Promise((r) => setTimeout(r, 50))
    },
    focus,
    bestView(files, preferred) {
      return findView(files, preferred, 2.2, false) ?? preferred
    },
    mostExposedView(files, pad = 2.4) {
      let best: { view: View; exposed: number } = { view: 'anterior', exposed: -1 }
      for (const v of ['anterior', 'posterior', 'left', 'right', 'superior', 'inferior'] as View[]) {
        jumpTo(files, v, pad)
        const e = this.exposure({ t: files }).t.exposed
        if (e > best.exposed + 0.02) best = { view: v, exposed: e } // ties keep the earlier (more familiar) view
      }
      return best
    },
    visibleAnchors: anchors,
    pinAnchors(frame, groups, preferred) {
      // the standard view showing the most groups; anchors computed for that view's resting camera
      let best: { view: View; n: number } = { view: preferred, n: -1 }
      for (const v of [preferred, ...(['anterior', 'posterior', 'left', 'right'] as View[]).filter((x) => x !== preferred)]) {
        jumpTo(frame, v)
        const n = groupAnchors(groups, 0.03, 30, true).filter((a) => a.visible).length
        if (n > best.n) best = { view: v, n }
        if (n === groups.length) break
      }
      jumpTo(frame, best.view)
      return { view: best.view, anchors: groupAnchors(groups) }
    },
    pinLayout(frame, ids, preferred, max, avoid) {
      // one id per structure and side, so part meshes of one structure count together
      const unitStructure: string[] = ['']
      const unitSide: Side[] = ['mid']
      const index = new Map<string, number>()
      const unitOf = (file: string) => {
        const m = MESHES[file]
        const key = `${m.structureId}|${m.side}`
        let u = index.get(key)
        if (u === undefined) {
          u = unitStructure.length
          unitStructure.push(m.structureId)
          unitSide.push(m.side)
          index.set(key, u)
        }
        return u
      }
      // cameras: the standard views of the whole region, then of each side alone (twice the size on screen,
      // which lets narrow structures be marked); the first that pins the most structures wins, preferring
      // badges sitting on their structures over leader lines
      // If that still leaves structures without a pin (long thin vessels and nerves), each of those halved, then
      // quartered, each at twice the size again.
      type Box = { min: V3; max: V3; center: V3; radius: number }
      const boxOf = (min: V3, max: V3): Box => ({
        min,
        max,
        center: [(min[0] + max[0]) / 2, (min[1] + max[1]) / 2, (min[2] + max[2]) / 2],
        radius: Math.hypot(max[0] - min[0], max[1] - min[1], max[2] - min[2]) / 2
      })
      // halve along the box's longest axis (a limb's length, the plexus's spread from neck to arm)
      const split = (b: Box): Box[] => {
        const ext = [0, 1, 2].map((k) => b.max[k] - b.min[k])
        const k = ext.indexOf(Math.max(...ext))
        const mid = (b.min[k] + b.max[k]) / 2
        const loMax = [...b.max] as V3
        const hiMin = [...b.min] as V3
        loMax[k] = mid
        hiMin[k] = mid
        return [boxOf(hiMin, b.max), boxOf(b.min, loMax)]
      }
      const sides = [frame, frame.filter((f) => MESHES[f].side === 'right'), frame.filter((f) => MESHES[f].side === 'left')]
        .filter((f, i) => i === 0 || (f.length > 0 && f.length < frame.length))
        .map((f) => { const b = bboxOf(f); return boxOf(b.min, b.max) })
      const halves = sides.flatMap(split)
      const quarters = halves.flatMap(split)
      const jumpToBox = (b: Box, v: View) => {
        void focusBox(b.center, b.radius, v, false, 1.08)
        controls.current?.update(0)
        camera.updateMatrixWorld()
      }
      const views = [preferred, ...(['anterior', 'posterior', 'left', 'right'] as View[]).filter((v) => v !== preferred)]
      const target = Math.min(max, ids.length)
      let bestPick: { framing: Box; view: View; spots: PinSpot[]; score: number } | null = null
      const tryFramings = (boxes: Box[]): boolean => {
        for (const framing of boxes)
          for (const view of views) {
            jumpToBox(framing, view)
            const spots = layoutPins(ids, max, avoid, unitOf, unitStructure, unitSide)
            const onTarget = spots.filter((s) => s.badge[0] === 0 && s.badge[1] === 0).length
            const score = spots.length * 100 + onTarget
            if (!bestPick || score > bestPick.score) bestPick = { framing, view, spots, score }
            if (spots.length === target && onTarget === target) return true
          }
        return false
      }
      if (!tryFramings(sides) && bestPick!.spots.length < target && !tryFramings(halves) && bestPick!.spots.length < Math.min(target, 3)) tryFramings(quarters)
      jumpToBox(bestPick!.framing, bestPick!.view)
      ;(window as any).__pinLayout = { view: bestPick!.view, spots: bestPick!.spots, avoid }
      return { view: bestPick!.view, spots: bestPick!.spots }
    },
    exposure(groups, samples = 48) {
      // From the current camera: what fraction of each group's surface samples are directly visible,
      // and which structure hides the most of the rest. Purely geometric, from the model itself.
      scene.updateMatrixWorld(true)
      camera.updateMatrixWorld()
      const blockers = [...registry.current.values()].filter((m) => m.visible && m.userData.pickable)
      const camPos = camera.getWorldPosition(new THREE.Vector3())
      const groupOfFile = new Map<string, string>()
      for (const [g, files] of Object.entries(groups)) for (const f of files) groupOfFile.set(f, g)
      const out: Record<string, { exposed: number; occluder?: string; occludedBy: number }> = {}
      for (const [g, files] of Object.entries(groups)) {
        const meshes = files.map((f) => registry.current.get(f)).filter((m): m is THREE.Mesh => !!m)
        const total = meshes.reduce((a, m) => a + m.geometry.getAttribute('position').count, 0)
        let seen = 0
        let n = 0
        const blockedBy = new Map<string, number>()
        for (const mesh of meshes) {
          mesh.updateWorldMatrix(true, false)
          const pos = mesh.geometry.getAttribute('position')
          const k = Math.max(1, Math.round((samples * pos.count) / Math.max(1, total)))
          const step = Math.max(1, Math.floor(pos.count / k))
          for (let i = 0; i < pos.count; i += step) {
            const v = new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld)
            const dir = v.clone().sub(camPos)
            const dist = dir.length()
            raycaster.set(camPos, dir.normalize())
            raycaster.far = dist + 0.002
            const hit = raycaster.intersectObjects(blockers, false)[0]
            n++
            const hf = hit?.object.userData.file as string | undefined
            if (!hit || (hf && groupOfFile.get(hf) === g)) seen++
            else if (hf) {
              const by = groupOfFile.get(hf) ?? MESHES[hf].structureId
              blockedBy.set(by, (blockedBy.get(by) ?? 0) + 1)
            }
          }
        }
        raycaster.far = Infinity
        const top = [...blockedBy.entries()].sort((a, b) => b[1] - a[1])[0]
        out[g] = { exposed: n ? seen / n : 0, occluder: top?.[0], occludedBy: top && n ? top[1] / n : 0 }
      }
      return out
    },
    seeThrough(files, minShare = 0.1, layers = 4) {
      scene.updateMatrixWorld(true)
      camera.updateMatrixWorld()
      const own = new Set(files.map((f) => MESHES[f]?.structureId))
      const camPos = camera.getWorldPosition(new THREE.Vector3())
      const points: THREE.Vector3[] = []
      for (const f of files) {
        const mesh = registry.current.get(f)
        if (!mesh) continue
        mesh.updateWorldMatrix(true, false)
        const pos = mesh.geometry.getAttribute('position')
        const step = Math.max(1, Math.floor((pos.count * files.length) / 96))
        for (let i = 0; i < pos.count; i += step) points.push(new THREE.Vector3(pos.getX(i), pos.getY(i), pos.getZ(i)).applyMatrix4(mesh.matrixWorld))
      }
      const peeled = new Set<string>()
      for (let layer = 0; layer < layers && points.length; layer++) {
        const blockers = [...registry.current.values()].filter(
          (m) => m.visible && m.userData.pickable && !peeled.has(MESHES[m.userData.file]?.structureId) && !own.has(MESHES[m.userData.file]?.structureId)
        )
        const count = new Map<string, number>()
        for (const p of points) {
          const dir = p.clone().sub(camPos)
          raycaster.set(camPos, dir.clone().normalize())
          raycaster.far = dir.length() - 0.0002 // touching layers count: the ciliary body lies right under the choroid
          const hit = raycaster.intersectObjects(blockers, false)[0]
          const sid = hit && MESHES[hit.object.userData.file]?.structureId
          if (sid) count.set(sid, (count.get(sid) ?? 0) + 1)
        }
        raycaster.far = Infinity
        const add = [...count].filter(([, n]) => n / points.length >= minShare).map(([sid]) => sid)
        if (!add.length) break
        add.forEach((sid) => peeled.add(sid))
      }
      return [...peeled]
    },
    reset: async (animate = true) => {
      const h = BOUNDS.max[1]
      await controls.current?.setLookAt(0, h * 0.5, (h * 0.56) / Math.tan((15 * Math.PI) / 180), 0, h * 0.5, 0, animate)
    },
  }))

  useEffect(() => {
    const h = BOUNDS.max[1]
    controls.current?.setLookAt(0, h * 0.5, (h * 0.56) / Math.tan((15 * Math.PI) / 180), 0, h * 0.5, 0, false)
    // test/debug hook (used by the e2e suite to verify geometry and camera)
    ;(window as any).__av = { camera, controls: controls.current, registry: registry.current, THREE }
  }, [])
  // Wheel/touchpad zoom. camera-controls' built-in handler is tuned for mouse wheels: a touchpad pinch
  // (ctrlKey wheel events with tiny deltas) becomes a weak FOV zoom and two-finger scrolls barely move.
  // We handle it ourselves with an exponential dolly; a mouse notch (deltaY≈100) feels exactly as before.
  // Zoom is centred on the mouse: the camera and its orbit point are both scaled about the surface point under
  // the pointer, so that point stays exactly where it is on screen (perspective is unchanged by scaling about a
  // point) and later rotations orbit nearer to it. Off the model, the point is where the pointer's ray crosses
  // the plane through the orbit point.
  useEffect(() => {
    const c = controls.current
    const el = gl.domElement
    if (!c) return
    const prevWheel = c.mouseButtons.wheel
    c.mouseButtons.wheel = 0 // ACTION.NONE
    const K = 0.01026 // ln(zoom factor) per deltaY unit — matches the old mouse-wheel feel
    const ray = new THREE.Raycaster()
    const endCam = (camera as THREE.PerspectiveCamera).clone()
    const pos = new THREE.Vector3()
    const tgt = new THREE.Vector3()
    const fwd = new THREE.Vector3()
    const plane = new THREE.Plane()
    const ndc = new THREE.Vector2()
    const onWheel = (e: WheelEvent) => {
      e.preventDefault()
      let dy = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaMode === 2 ? e.deltaY * 400 : e.deltaY
      // Touchpad input: pinch (ctrlKey) or small continuous scroll deltas (a mouse notch is ≥ ~100).
      if (e.ctrlKey) dy *= 4
      else if (Math.abs(dy) < 60) dy *= 3
      const lnScale = Math.max(-1.2, Math.min(1.2, dy * K))
      // where the camera is heading (a zoom still gliding in counts as done), so quick notches compound smoothly
      c.getPosition(pos, true)
      c.getTarget(tgt, true)
      const dist = pos.distanceTo(tgt)
      const s = Math.min(6, Math.max(0.05, dist * Math.exp(lnScale))) / dist
      if (Math.abs(s - 1) < 1e-6) return
      const rect = el.getBoundingClientRect()
      ndc.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
      if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) ndc.set(0, 0)
      endCam.copy(camera as THREE.PerspectiveCamera)
      endCam.position.copy(pos)
      endCam.lookAt(tgt)
      endCam.updateMatrixWorld()
      ray.setFromCamera(ndc, endCam)
      const shown = [...registry.current.values()].filter((m) => m.visible && ((m.material as THREE.Material).opacity ?? 1) > 0.05)
      const hit = ray.intersectObjects(shown, false)[0]
      const p = hit ? hit.point : ray.ray.intersectPlane(plane.setFromNormalAndCoplanarPoint(endCam.getWorldDirection(fwd), tgt), new THREE.Vector3())
      if (!p) return void c.dollyTo(dist * s, true)
      pos.sub(p).multiplyScalar(s).add(p)
      tgt.sub(p).multiplyScalar(s).add(p)
      c.setLookAt(pos.x, pos.y, pos.z, tgt.x, tgt.y, tgt.z, true)
    }
    el.addEventListener('wheel', onWheel, { passive: false })
    return () => {
      el.removeEventListener('wheel', onWheel)
      c.mouseButtons.wheel = prevWheel
    }
  }, [gl])
  void scene
  return <CameraControls ref={controls} makeDefault minDistance={0.05} maxDistance={6} dollySpeed={0.6} smoothTime={0.35} />
}

export const Viewer = forwardRef<ViewerHandle, Props>(function Viewer(props, ref) {
  const registry = useRef(new Map<string, THREE.Mesh>())
  const [ready, setReady] = useState(false)
  // Lazy bundles: once requested they stay loaded (cheap to keep, slow to re-fetch).
  const [loaded, setLoaded] = useState<Set<string>>(() => new Set())
  const [requested, setRequested] = useState<string[]>([])
  const want = (props.systems ?? []).map((s) => SYSTEM_BY_ID[s].bundle)
  const wantKey = want.join(',')
  useEffect(() => {
    setRequested((r) => (want.every((b) => r.includes(b)) ? r : [...new Set([...r, ...want])]))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wantKey])
  const onLoaded = useCallback((b: string) => setLoaded((l) => (l.has(b) ? l : new Set([...l, b]))), [])
  const waiting = [...new Set([...EAGER_BUNDLES, ...want])].filter((b) => !loaded.has(b))
  const pending = useRef<() => boolean>(() => true)
  pending.current = () => waiting.length > 0
  return (
    <div style={{ position: 'absolute', inset: 0 }}>
      {!ready && <div className="loading">Loading 3D anatomy…</div>}
      {ready && waiting.length > 0 && (
        <div className="loading small" style={{ top: 'auto', bottom: 16 }}>
          Loading {waiting.map((b) => SYSTEMS.find((s) => s.bundle === b)?.label.toLowerCase()).join(', ')}…
        </div>
      )}
      <Canvas camera={{ fov: 30, near: 0.01, far: 50 }} dpr={[1, 1.5]} gl={{ antialias: true }} onCreated={() => undefined}>
        <color attach="background" args={['#14161a']} />
        <hemisphereLight args={['#ffffff', '#3a3f4a', 0.9]} />
        <directionalLight position={[2, 4, 3]} intensity={1.6} />
        <directionalLight position={[-3, 2, -2]} intensity={0.7} />
        <directionalLight position={[0, -3, 1]} intensity={0.25} />
        <Suspense fallback={null}>
          <Models {...props} registry={registry} bundles={requested} onLoaded={onLoaded} />
          <ReadySignal onReady={() => setReady(true)} />
        </Suspense>
        <Rig handleRef={ref} registry={registry} pending={pending} />
        {props.pins?.map((p) => (
          <Html key={p.id} position={p.position} zIndexRange={[30, 10]} style={{ pointerEvents: 'none' }}>
            {p.content}
          </Html>
        ))}
        {props.children}
        <Orientation />
      </Canvas>
      <div className="gizmo" id="orient" />
    </div>
  )
})

/** Live patient-orientation readout (accuracy aid: always know which side is the patient's left). */
function Orientation() {
  const last = useRef(0)
  useFrame(({ camera, clock }) => {
    if (clock.elapsedTime - last.current < 0.2) return
    last.current = clock.elapsedTime
    const el = document.getElementById('orient')
    if (!el) return
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0)
    const fwd = new THREE.Vector3()
    camera.getWorldDirection(fwd)
    const facing =
      Math.abs(fwd.y) > 0.75
        ? fwd.y < 0
          ? 'Looking down (superior view)'
          : 'Looking up (inferior view)'
        : Math.abs(fwd.z) >= Math.abs(fwd.x)
          ? fwd.z < 0
            ? 'Anterior view (facing the patient)'
            : 'Posterior view (behind the patient)'
          : fwd.x < 0
            ? "Lateral view of the patient's LEFT side"
            : "Lateral view of the patient's RIGHT side"
    const lr =
      right.x > 0.35
        ? "Patient's LEFT is on your right"
        : right.x < -0.35
          ? "Patient's LEFT is on your left"
          : right.z > 0
            ? 'Anterior is on your right'
            : 'Anterior is on your left'
    el.innerHTML = '<b>' + facing + '</b><br/>' + lr
  })
  return null
}

function ReadySignal({ onReady }: { onReady: () => void }) {
  useEffect(() => onReady(), [onReady])
  return null
}

export const VIEW_LABEL: Record<View, string> = {
  anterior: 'Anterior view',
  posterior: 'Posterior view',
  left: 'Left lateral view',
  right: 'Right lateral view',
  superior: 'Superior view',
  inferior: 'Inferior view'
}
