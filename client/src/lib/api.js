// Every call to the Flask back end goes through here.
const BASE = import.meta.env.VITE_API_URL ?? ''

async function call(path, options) {
  const res = await fetch(BASE + path, options)
  const data = await res.json().catch(() => ({}))
  if (!res.ok) throw new Error(data.error ?? `Request failed (${res.status})`)
  return data
}

export const wake = () => fetch(BASE + '/api/health').catch(() => {})
export const listSamples = () => call('/api/samples')
export const openSample = (name) => call(`/api/samples/${name}`, { method: 'POST' })
export const getElement = (id, guid) => call(`/api/models/${id}/elements/${encodeURIComponent(guid)}`)
export const glbUrl = (id) => `${BASE}/api/models/${id}/model.glb`

export function uploadIfc(file) {
  const form = new FormData()
  form.append('file', file)
  return call('/api/models', { method: 'POST', body: form })
}
