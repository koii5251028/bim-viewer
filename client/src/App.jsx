// The page: open a model on the left, view it in the middle, read an
// element's properties on the right. All 3D work is done by lib/viewer.js.
import { useEffect, useMemo, useRef, useState } from 'react'
import { Viewer, HEAT_CSS } from './lib/viewer.js'
import { getElement, glbUrl, listSamples, openSample, uploadIfc, wake } from './lib/api.js'

const HIDDEN_BY_DEFAULT = ['IfcSpace', 'IfcOpeningElement']
const METRICS = {
  area: { label: 'Surface area', unit: 'm²' },
  volume: { label: 'Volume', unit: 'm³' },
  top: { label: 'Top height', unit: 'm' },
}
const SAMPLE_LABELS = { house: 'Small house', bridge: 'Bridge', park: 'Park' }

const fmt = (n, d = 2) => (n == null ? '—' : Number(n).toFixed(d))
const kb = (b) => `${Math.round(b / 1024).toLocaleString()} KB`

export default function App() {
  const mountRef = useRef(null)
  const viewerRef = useRef(null)

  const [samples, setSamples] = useState([])
  const [model, setModel] = useState(null) // the API's answer for the open model
  const [busy, setBusy] = useState(null) // message while loading
  const [error, setError] = useState(null)
  const [timing, setTiming] = useState(null)
  const [fps, setFps] = useState(null)

  const [hiddenTypes, setHiddenTypes] = useState(new Set(HIDDEN_BY_DEFAULT))
  const [isolated, setIsolated] = useState(false)
  const [selected, setSelected] = useState(null) // GUID
  const [props, setProps] = useState(null)
  const [mode, setMode] = useState('select')
  const [measure, setMeasure] = useState(null)
  const [section, setSection] = useState(null) // 0–100 % of the model height, or null
  const [metric, setMetric] = useState(null)
  const [range, setRange] = useState(null)

  // create the 3D viewer once
  useEffect(() => {
    const v = new Viewer(mountRef.current, {
      onPick: setSelected,
      onMeasure: setMeasure,
      onFps: setFps,
    })
    viewerRef.current = v
    wake()
    listSamples().then(setSamples).catch(() => setError('The server is not reachable yet. Try again in a minute.'))
    return () => v.dispose()
  }, [])

  // open a model: ask the API to convert it, then download and draw the GLB
  async function open(request, label) {
    setError(null)
    setBusy(`Converting ${label}…`)
    const slow = setTimeout(() => setBusy(`Converting ${label}… The free server may take up to a minute to wake up.`), 4000)
    try {
      const t0 = performance.now()
      const result = await request()
      const t1 = performance.now()
      setBusy(`Loading ${label}…`)
      const { downloadMs, parseMs } = await viewerRef.current.load(glbUrl(result.id))
      setModel(result)
      setTiming({ requestMs: Math.round(t1 - t0), convertMs: Math.round(result.convertSeconds * 1000), downloadMs, parseMs })
      setSelected(null)
      setProps(null)
      setIsolated(false)
      setSection(null)
      setMetric(null)
      setRange(null)
      setMode('select')
      setHiddenTypes(new Set(HIDDEN_BY_DEFAULT))
    } catch (e) {
      setError(e.message)
    } finally {
      clearTimeout(slow)
      setBusy(null)
    }
  }

  // element types with counts, for the left panel
  const types = useMemo(() => {
    const counts = new Map()
    for (const e of model?.elements ?? []) counts.set(e.type, (counts.get(e.type) ?? 0) + 1)
    return [...counts.entries()].sort((a, b) => b[1] - a[1])
  }, [model])

  // keep the 3D view in step with the type checkboxes
  useEffect(() => {
    const v = viewerRef.current
    if (!model || isolated) return
    for (const e of model.elements) v.setVisible([e.guid], !hiddenTypes.has(e.type))
  }, [model, hiddenTypes, isolated])

  // fetch properties of the selected element
  useEffect(() => {
    if (!selected || !model) return setProps(null)
    let stale = false
    getElement(model.id, selected)
      .then((p) => !stale && setProps(p))
      .catch((e) => !stale && setError(e.message))
    return () => (stale = true)
  }, [selected, model])

  useEffect(() => viewerRef.current?.setMode(mode), [mode])

  useEffect(() => {
    const v = viewerRef.current
    if (!v?.bounds || section == null) return v?.setSection(null)
    const { min, max } = v.bounds
    v.setSection(min.y + ((max.y - min.y) * section) / 100)
  }, [section, model])

  useEffect(() => {
    const v = viewerRef.current
    if (!model || !metric) return setRange(v?.setHeatmap(null))
    setRange(v.setHeatmap(new Map(model.elements.map((e) => [e.guid, e[metric]]))))
  }, [metric, model])

  function toggleType(type) {
    const next = new Set(hiddenTypes)
    next.has(type) ? next.delete(type) : next.add(type)
    setHiddenTypes(next)
  }

  function pickFromList(guid) {
    viewerRef.current.select(guid)
    setSelected(guid)
  }

  function saveScreenshot() {
    const a = document.createElement('a')
    a.href = viewerRef.current.screenshot()
    a.download = 'ifc-viewer.png'
    a.click()
  }

  const selectedSummary = model?.elements.find((e) => e.guid === selected)

  return (
    <div className="app">
      <header className="top">
        <h1>IFC Viewer</h1>
        <p>Open a building model in the browser, no BIM software needed.</p>
      </header>

      <aside className="left">
        <section>
          <h2>Open a model</h2>
          <div className="samples">
            {samples.map((s) => (
              <button key={s.name} disabled={!!busy} onClick={() => open(() => openSample(s.name), SAMPLE_LABELS[s.name] ?? s.name)}>
                <span>{SAMPLE_LABELS[s.name] ?? s.name}</span>
                <small>{kb(s.bytes)}</small>
              </button>
            ))}
          </div>
          <label className="upload">
            <input
              type="file"
              accept=".ifc"
              disabled={!!busy}
              onChange={(e) => {
                const f = e.target.files[0]
                e.target.value = ''
                if (f) open(() => uploadIfc(f), f.name)
              }}
            />
            Upload your own .ifc
          </label>
          <p className="hint">Samples are buildingSMART’s official IFC test files.</p>
        </section>

        {model && (
          <section>
            <h2>Elements</h2>
            <ul className="types">
              {types.map(([type, n]) => (
                <li key={type}>
                  <label>
                    <input type="checkbox" checked={!hiddenTypes.has(type)} onChange={() => toggleType(type)} disabled={isolated} />
                    <span className="type">{type.replace(/^Ifc/, '')}</span>
                    <span className="count">{n}</span>
                  </label>
                </li>
              ))}
            </ul>
          </section>
        )}
      </aside>

      <main className="stage">
        <div className="toolbar">
          <div className="group">
            <button className={mode === 'select' ? 'on' : ''} onClick={() => setMode('select')}>Select</button>
            <button className={mode === 'measure' ? 'on' : ''} onClick={() => setMode('measure')} disabled={!model}>Measure</button>
          </div>
          <div className="group">
            <button onClick={() => { viewerRef.current.isolate(selected); setIsolated(true) }} disabled={!selected}>Isolate</button>
            <button onClick={() => { setIsolated(false); viewerRef.current.fit() }} disabled={!isolated}>Show all</button>
            <button onClick={() => viewerRef.current.fit()} disabled={!model}>Fit view</button>
          </div>
          <label className="group slider">
            <input type="checkbox" checked={section != null} onChange={(e) => setSection(e.target.checked ? 60 : null)} disabled={!model} />
            Section
            <input type="range" min="1" max="100" value={section ?? 60} onChange={(e) => setSection(+e.target.value)} disabled={section == null} />
          </label>
          <label className="group">
            Heatmap
            <select value={metric ?? ''} onChange={(e) => setMetric(e.target.value || null)} disabled={!model}>
              <option value="">Off</option>
              {Object.entries(METRICS).map(([k, m]) => (
                <option key={k} value={k}>{m.label}</option>
              ))}
            </select>
          </label>
          <button onClick={saveScreenshot} disabled={!model}>Screenshot</button>
        </div>

        <div className="canvas" ref={mountRef}>
          {!model && !busy && <p className="empty">Choose a sample on the left, or upload an IFC file.</p>}
          {busy && <p className="busy">{busy}</p>}
          {error && <p className="error" role="alert">{error}</p>}
          {mode === 'measure' && (
            <p className="note">
              {measure
                ? `Distance ${fmt(measure.distance)} m (Δx ${fmt(measure.dx)}, Δy ${fmt(measure.dy)}, Δz ${fmt(measure.dz)})`
                : 'Click two points on the model.'}
            </p>
          )}
          {range && metric && (
            <div className="legend">
              <span>{fmt(range.lo)}</span>
              <i style={{ background: HEAT_CSS }} />
              <span>{fmt(range.hi)} {METRICS[metric].unit}</span>
            </div>
          )}
          <dl className="stats">
            {model && (
              <>
                <dt>IFC</dt><dd>{model.schema}, {kb(model.ifcBytes)}</dd>
                <dt>Elements</dt><dd>{model.elements.length}</dd>
                <dt>Convert</dt><dd>{timing.convertMs} ms</dd>
                <dt>Download</dt><dd>{kb(model.glbBytes)}, {timing.downloadMs} ms</dd>
                <dt>Parse</dt><dd>{timing.parseMs} ms</dd>
              </>
            )}
            <dt>FPS</dt><dd>{fps ?? '—'}</dd>
          </dl>
        </div>
      </main>

      <aside className="right">
        <h2>Properties</h2>
        {!selectedSummary && <p className="hint">Click an element to see its properties.</p>}
        {selectedSummary && (
          <>
            <p className="el-type">{selectedSummary.type}</p>
            <p className="el-name">{selectedSummary.name || 'Unnamed'}</p>
            <dl className="attrs">
              <dt>GUID</dt><dd className="mono">{selectedSummary.guid}</dd>
              <dt>Storey</dt><dd>{selectedSummary.storey || '—'}</dd>
              <dt>Surface area</dt><dd>{fmt(selectedSummary.area)} m²</dd>
              <dt>Volume</dt><dd>{selectedSummary.volume == null ? 'not a closed solid' : `${fmt(selectedSummary.volume)} m³`}</dd>
              <dt>Top height</dt><dd>{fmt(selectedSummary.top)} m</dd>
            </dl>
            {!props && <p className="hint">Loading property sets…</p>}
            {props && Object.keys(props.psets).length === 0 && <p className="hint">This element has no property sets.</p>}
            {props &&
              Object.entries(props.psets).map(([name, set]) => (
                <details key={name} open>
                  <summary>{name}</summary>
                  <dl>
                    {Object.entries(set)
                      .filter(([k]) => k !== 'id')
                      .map(([k, v]) => (
                        <div key={k} className="row">
                          <dt>{k}</dt>
                          <dd>{typeof v === 'number' ? fmt(v, 3) : String(v)}</dd>
                        </div>
                      ))}
                  </dl>
                </details>
              ))}
            <h3>All {selectedSummary.type.replace(/^Ifc/, '')} elements</h3>
            <ul className="siblings">
              {model.elements
                .filter((e) => e.type === selectedSummary.type)
                .map((e) => (
                  <li key={e.guid}>
                    <button className={e.guid === selected ? 'on' : ''} onClick={() => pickFromList(e.guid)}>
                      {e.name || e.guid}
                    </button>
                  </li>
                ))}
            </ul>
          </>
        )}
      </aside>
    </div>
  )
}
