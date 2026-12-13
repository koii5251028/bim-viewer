# IFC Viewer

Open an IFC building model in the browser, with no BIM software installed.
Upload an `.ifc` file (or pick a sample), then orbit around it, click any element
to read its properties, cut a section, measure, colour elements by a quantity,
and save a screenshot.

**Stack:** React, three.js (plain, no wrapper), Python, Flask, IfcOpenShell, trimesh.

## How it works

```
browser                         Flask API                        IfcOpenShell
───────                         ─────────                        ────────────
upload .ifc  ──POST /api/models──▶  save file  ──────────────────▶ read every element's
                                                                   triangles, in world
                                    GLB + element list ◀────────── coordinates
download GLB ◀─GET …/model.glb──
click element ─GET …/elements/<GUID>─▶ property sets of that element
```

- **One mesh per element, named by its GUID.** The converter writes every IFC
  element as its own mesh whose name is the element's `GlobalId`. A click in the
  viewer gives the mesh, the mesh name is the GUID, and the GUID is all the API
  needs to look the element up again in the IFC file.
- **Light element list.** The conversion also returns, for every element, its IFC
  type, name, storey, surface area, volume (when the mesh is a closed solid) and
  top height. The left panel, the heatmap and the properties header use only
  this list; full property sets are fetched one element at a time.
- **IFC is Z-up, three.js is Y-up.** Axes are swapped during conversion.
- **Converted once.** Each model is converted on first open and cached on disk.

## Features

| Feature | How |
|---|---|
| Auto-fit | Frames the visible elements; tiny marker objects far from the model (geo-reference points) are ignored |
| Click to inspect | Raycast → GUID → `GET /api/models/<id>/elements/<GUID>` → IFC property sets |
| Show / hide by type | One checkbox per IFC class; `IfcSpace` and `IfcOpeningElement` start hidden |
| Isolate | Shows only the selected element and refits |
| Section | A horizontal clipping plane, 1–100 % of the model height; clipped parts can't be clicked |
| Measure | Two clicks; straight distance plus Δx, Δy, Δz in metres |
| Heatmap | Colours elements by surface area, volume or top height, with a legend |
| Screenshot | Saves the current view as PNG |
| Performance readout | Server conversion time, GLB size and download time, parse time, live FPS |

## Performance

Samples are buildingSMART's official IFC test files
([Sample-Test-Files](https://github.com/buildingSMART/Sample-Test-Files)), one of each
schema version. Conversion measured on the development machine with one worker process.

| Model | Schema | IFC size | Elements | Converted GLB | Conversion |
|---|---|---|---|---|---|
| Small house | IFC2X3 | 90 KB | 14 | 33 KB | 0.15 s |
| Bridge | IFC4 | 1.7 MB | 48 | 164 KB | 2.4 s |
| Park | IFC4X3 | 2.3 MB | 101 | 294 KB | 3.3 s |

The GLB is about 3 to 10 times smaller than the IFC file, and parsing it in the browser
takes under 10 ms for all three. Frame rate depends on the viewer's graphics hardware;
the readout in the bottom-left corner shows it live.

## Run it

Needs Python 3.11+ and Node.js 20+.

**1. Back end** (in one terminal)

```bash
cd server
python -m venv .venv
.venv\Scripts\activate          # macOS/Linux: source .venv/bin/activate
pip install -r requirements.txt
python app.py                   # http://localhost:5000
```

**2. Front end** (in a second terminal)

```bash
cd client
npm install
npm run dev                     # http://localhost:5173
```

## Files

| Path | What it does |
|---|---|
| `server/convert.py` | IFC → GLB + element list; property sets of one element |
| `server/app.py` | REST API: samples, upload, GLB download, element properties |
| `server/samples/` | Three buildingSMART sample models |
| `client/src/lib/viewer.js` | All three.js code: loading, fit, picking, section, measure, heatmap, screenshot |
| `client/src/lib/api.js` | Calls to the API |
| `client/src/App.jsx` | The page: model list, element types, toolbar, properties panel |

## Limits and next steps

- Uploaded models are kept on the server's disk, which a free host may wipe on restart.
- Large models (tens of MB) would need conversion in a background job rather than
  inside the upload request, and streaming the GLB.
- Next: storey filter, vertical section planes, and rule checks on element properties
  (for example, minimum door widths) as a step towards automated code checking.
