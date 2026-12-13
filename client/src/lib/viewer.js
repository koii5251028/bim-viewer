// Everything 3D lives here, in plain three.js. React only calls these
// methods and listens for the callbacks; it never touches the scene.
import * as THREE from 'three'
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js'
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js'

const SELECT_COLOR = new THREE.Color('#1f6feb')

export class Viewer {
  constructor(container, { onPick, onMeasure, onFps }) {
    this.container = container
    this.onPick = onPick
    this.onMeasure = onMeasure
    this.onFps = onFps

    // preserveDrawingBuffer keeps the last frame readable, for screenshots
    this.renderer = new THREE.WebGLRenderer({ antialias: true, preserveDrawingBuffer: true })
    this.renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2))
    this.renderer.localClippingEnabled = true
    container.appendChild(this.renderer.domElement)

    this.scene = new THREE.Scene()
    this.scene.background = new THREE.Color('#f4f5f6')
    this.scene.add(new THREE.HemisphereLight('#ffffff', '#b9bec4', 1.6))
    const sun = new THREE.DirectionalLight('#ffffff', 1.4)
    sun.position.set(30, 50, 20)
    this.scene.add(sun)

    this.camera = new THREE.PerspectiveCamera(45, 1, 0.05, 5000)
    this.controls = new OrbitControls(this.camera, this.renderer.domElement)
    this.controls.enableDamping = true

    this.model = null
    this.meshes = new Map() // GUID -> mesh
    this.selected = null
    this.mode = 'select' // or 'measure'
    this.measurePoints = []
    this.measureGroup = new THREE.Group()
    this.scene.add(this.measureGroup)
    this.sectionPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 0)
    this.sectionOn = false

    this.raycaster = new THREE.Raycaster()
    this.pointer = new THREE.Vector2()
    this.downAt = null
    const el = this.renderer.domElement
    el.addEventListener('pointerdown', (e) => (this.downAt = [e.clientX, e.clientY]))
    el.addEventListener('pointerup', (e) => this.handleClick(e))

    this.resize = this.resize.bind(this)
    new ResizeObserver(this.resize).observe(container)
    this.resize()

    // render loop, with a frames-per-second counter
    this.frames = 0
    this.lastFpsAt = performance.now()
    const loop = () => {
      this.raf = requestAnimationFrame(loop)
      this.controls.update()
      this.renderer.render(this.scene, this.camera)
      this.frames += 1
      const now = performance.now()
      if (now - this.lastFpsAt >= 1000) {
        this.onFps?.(Math.round((this.frames * 1000) / (now - this.lastFpsAt)))
        this.frames = 0
        this.lastFpsAt = now
      }
    }
    loop()
  }

  resize() {
    const { clientWidth: w, clientHeight: h } = this.container
    if (!w || !h) return
    this.renderer.setSize(w, h)
    this.camera.aspect = w / h
    this.camera.updateProjectionMatrix()
  }

  // Download and draw a GLB. Returns how long the download and the parse took.
  async load(url) {
    this.clear()
    const t0 = performance.now()
    const buffer = await fetch(url).then((r) => {
      if (!r.ok) throw new Error('Could not download the model.')
      return r.arrayBuffer()
    })
    const t1 = performance.now()
    const gltf = await new GLTFLoader().parseAsync(buffer, '')
    const t2 = performance.now()

    this.model = gltf.scene
    this.model.traverse((o) => {
      if (!o.isMesh) return
      // the GLB has no normals; give every triangle its own flat normal
      // (un-indexing first, so corners of a box don't get smoothed)
      if (!o.geometry.attributes.normal) {
        const flat = o.geometry.index ? o.geometry.toNonIndexed() : o.geometry
        flat.computeVertexNormals()
        o.geometry.dispose()
        o.geometry = flat
      }
      // one material per element, so each can be highlighted or coloured alone
      o.material = new THREE.MeshStandardMaterial({
        vertexColors: true,
        side: THREE.DoubleSide,
        roughness: 0.9,
        clippingPlanes: [this.sectionPlane],
        clipShadows: true,
      })
      o.material.clippingPlanes = this.sectionOn ? [this.sectionPlane] : []
      // keep IFC's transparency (e.g. glass, or a "gross volume" box)
      const col = o.geometry.attributes.color
      if (col?.itemSize === 4) {
        let minAlpha = 1
        for (let i = 3; i < col.array.length; i += 4) minAlpha = Math.min(minAlpha, col.getW(i / 4 | 0))
        if (minAlpha < 0.99) {
          o.material.transparent = true
          o.material.depthWrite = false
        }
      }
      this.meshes.set(o.name, o)
    })
    this.scene.add(this.model)
    this.fit()
    return { downloadMs: Math.round(t1 - t0), parseMs: Math.round(t2 - t1) }
  }

  clear() {
    if (this.model) {
      this.scene.remove(this.model)
      this.model.traverse((o) => {
        if (o.isMesh) {
          o.geometry.dispose()
          o.material.dispose()
        }
      })
    }
    this.model = null
    this.meshes.clear()
    this.selected = null
    this.clearMeasure()
  }

  // Point the camera at whatever is visible, whatever the model's size.
  fit() {
    // Models often hold tiny marker objects (a geo-reference point, an
    // origin cube) far from the building. Fit to the elements that are not
    // tiny compared with the whole, so the building fills the view.
    const visible = [...this.meshes.values()].filter((m) => m.visible)
    const all = new THREE.Box3()
    for (const m of visible) all.expandByObject(m)
    if (all.isEmpty()) return
    const whole = all.getSize(new THREE.Vector3()).length()
    const boxes = visible.map((m) => new THREE.Box3().setFromObject(m))
    const diag = (b) => b.getSize(new THREE.Vector3()).length()
    // 1. the big elements set the extent
    const big = new THREE.Box3()
    for (const b of boxes) if (diag(b) >= whole * 0.1) big.union(b)
    if (big.isEmpty()) big.copy(all)
    // 2. small ones count only if they sit in or near the big ones
    const near = big.clone().expandByScalar(diag(big) * 0.1)
    const box = big.clone()
    for (const b of boxes) if (near.intersectsBox(b)) box.union(b)
    const size = box.getSize(new THREE.Vector3()).length()
    const centre = box.getCenter(new THREE.Vector3())
    const dir = new THREE.Vector3(1, 0.8, 1.2).normalize()
    this.camera.position.copy(centre).addScaledVector(dir, size * 1.1)
    this.camera.near = size / 1000
    this.camera.far = size * 20
    this.camera.updateProjectionMatrix()
    this.controls.target.copy(centre)
    this.controls.update()
    this.bounds = box
  }

  // ---- visibility ----
  setVisible(guids, visible) {
    for (const g of guids) {
      const m = this.meshes.get(g)
      if (m) m.visible = visible
    }
  }

  isolate(guid) {
    for (const [g, m] of this.meshes) m.visible = g === guid
    this.fit()
  }

  // ---- selection ----
  select(guid) {
    if (this.selected) this.selected.material.emissive.set('#000000')
    this.selected = guid ? this.meshes.get(guid) ?? null : null
    if (this.selected) this.selected.material.emissive.copy(SELECT_COLOR).multiplyScalar(0.55)
  }

  handleClick(e) {
    if (!this.downAt) return
    const moved = Math.hypot(e.clientX - this.downAt[0], e.clientY - this.downAt[1])
    this.downAt = null
    if (moved > 4) return // that was a camera drag
    const hit = this.hitTest(e)
    if (this.mode === 'measure') {
      if (hit) this.addMeasurePoint(hit.point)
      return
    }
    const guid = hit ? hit.object.name : null
    this.select(guid)
    this.onPick?.(guid)
  }

  hitTest(e) {
    const rect = this.renderer.domElement.getBoundingClientRect()
    this.pointer.set(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1)
    this.raycaster.setFromCamera(this.pointer, this.camera)
    const visible = [...this.meshes.values()].filter((m) => m.visible)
    const hits = this.raycaster.intersectObjects(visible, false)
    // parts cut away by the section plane can't be clicked
    return hits.find((h) => !this.sectionOn || this.sectionPlane.distanceToPoint(h.point) >= 0) ?? null
  }

  // ---- section: cut everything above a height ----
  setSection(height) {
    this.sectionOn = height != null
    if (this.sectionOn) this.sectionPlane.constant = height
    for (const m of this.meshes.values()) m.material.clippingPlanes = this.sectionOn ? [this.sectionPlane] : []
  }

  // ---- two-point measurement ----
  setMode(mode) {
    this.mode = mode
    this.clearMeasure()
  }

  addMeasurePoint(p) {
    if (this.measurePoints.length === 2) this.clearMeasure()
    this.measurePoints.push(p.clone())
    const r = (this.bounds?.getSize(new THREE.Vector3()).length() ?? 10) / 300
    const dot = new THREE.Mesh(new THREE.SphereGeometry(r, 12, 8), new THREE.MeshBasicMaterial({ color: '#d1242f', depthTest: false }))
    dot.position.copy(p)
    dot.renderOrder = 10
    this.measureGroup.add(dot)
    if (this.measurePoints.length === 2) {
      const [a, b] = this.measurePoints
      const line = new THREE.Line(
        new THREE.BufferGeometry().setFromPoints([a, b]),
        new THREE.LineBasicMaterial({ color: '#d1242f', depthTest: false }),
      )
      line.renderOrder = 10
      this.measureGroup.add(line)
      this.onMeasure?.({ distance: a.distanceTo(b), dx: Math.abs(b.x - a.x), dy: Math.abs(b.y - a.y), dz: Math.abs(b.z - a.z) })
    } else {
      this.onMeasure?.(null)
    }
  }

  clearMeasure() {
    for (const o of [...this.measureGroup.children]) {
      o.geometry.dispose()
      o.material.dispose()
      this.measureGroup.remove(o)
    }
    this.measurePoints = []
    this.onMeasure?.(null)
  }

  // ---- heatmap: colour each element by a number ----
  // values: Map GUID -> number (or null). Pass null to restore real colours.
  setHeatmap(values) {
    let lo = Infinity
    let hi = -Infinity
    if (values) for (const v of values.values()) if (v != null) ((lo = Math.min(lo, v)), (hi = Math.max(hi, v)))
    for (const [g, m] of this.meshes) {
      const v = values?.get(g)
      m.material.vertexColors = !values
      if (values) m.material.color.copy(v == null ? new THREE.Color('#d0d3d6') : heat((v - lo) / (hi - lo || 1)))
      else m.material.color.set('#ffffff')
      m.material.needsUpdate = true
    }
    return values ? { lo, hi } : null
  }

  screenshot() {
    this.renderer.render(this.scene, this.camera)
    return this.renderer.domElement.toDataURL('image/png')
  }

  dispose() {
    cancelAnimationFrame(this.raf)
    this.clear()
    this.renderer.dispose()
    this.renderer.domElement.remove()
  }
}

// 0 -> pale yellow, 1 -> deep red
const HEAT = ['#fff3b0', '#f9c46b', '#ef8a3c', '#d9482b', '#9c1c22'].map((c) => new THREE.Color(c))
export function heat(t) {
  const x = Math.min(Math.max(t, 0), 1) * (HEAT.length - 1)
  const i = Math.min(Math.floor(x), HEAT.length - 2)
  return HEAT[i].clone().lerp(HEAT[i + 1], x - i)
}
export const HEAT_CSS = 'linear-gradient(90deg, #fff3b0, #f9c46b, #ef8a3c, #d9482b, #9c1c22)'
