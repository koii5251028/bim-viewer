# REST API for the BIM viewer.
#   GET  /api/health                         is the server up?
#   GET  /api/samples                        the bundled sample models
#   POST /api/models                         upload an .ifc file (form field "file")
#   POST /api/samples/<name>                 open one of the bundled samples
#   GET  /api/models/<id>/model.glb          the converted 3D model
#   GET  /api/models/<id>/elements/<guid>    one element's properties
import json
import os
import re
import shutil
import time
import uuid
from pathlib import Path

from flask import Flask, abort, jsonify, request, send_file
from flask_cors import CORS

from convert import convert, properties

HERE = Path(__file__).parent
SAMPLES = HERE / "samples"
STORE = Path(os.environ.get("STORE_DIR", HERE / "store"))
STORE.mkdir(exist_ok=True)
MAX_MODELS = 30  # oldest uploads are deleted beyond this

app = Flask(__name__)
app.config["MAX_CONTENT_LENGTH"] = 30 * 1024 * 1024  # 30 MB upload limit
CORS(app, origins=os.environ.get("CLIENT_ORIGIN", "*"))

ID_RE = re.compile(r"^[a-z0-9-]{1,64}$")


def model_dir(model_id):
    if not ID_RE.match(model_id):  # never let a request walk outside the store
        abort(404)
    d = STORE / model_id
    if not d.is_dir():
        abort(404)
    return d


def open_model(model_id, ifc_path):
    """Convert once, cache the result next to the IFC file."""
    d = STORE / model_id
    meta_path = d / "meta.json"
    if meta_path.exists():
        return json.loads(meta_path.read_text())
    started = time.perf_counter()
    result = convert(str(ifc_path), str(d / "model.glb"))
    result["id"] = model_id
    result["convertSeconds"] = round(time.perf_counter() - started, 3)
    result["ifcBytes"] = ifc_path.stat().st_size
    result["glbBytes"] = (d / "model.glb").stat().st_size
    meta_path.write_text(json.dumps(result))
    return result


def prune():
    uploads = sorted((p for p in STORE.iterdir() if p.is_dir() and not p.name.startswith("sample-")), key=lambda p: p.stat().st_mtime)
    for old in uploads[:-MAX_MODELS]:
        shutil.rmtree(old, ignore_errors=True)


@app.get("/api/health")
def health():
    return {"ok": True}


@app.get("/api/samples")
def samples():
    return jsonify([{"name": p.stem, "bytes": p.stat().st_size} for p in sorted(SAMPLES.glob("*.ifc"), key=lambda p: p.stat().st_size)])


@app.post("/api/samples/<name>")
def open_sample(name):
    src = SAMPLES / f"{name}.ifc"
    if not ID_RE.match(name.lower()) or not src.exists():
        abort(404)
    model_id = f"sample-{name.lower()}"
    d = STORE / model_id
    d.mkdir(exist_ok=True)
    ifc = d / "model.ifc"
    if not ifc.exists():
        shutil.copy(src, ifc)
    return open_model(model_id, ifc)


@app.post("/api/models")
def upload():
    f = request.files.get("file")
    if not f or not f.filename.lower().endswith(".ifc"):
        return {"error": "Choose an .ifc file to upload."}, 400
    model_id = uuid.uuid4().hex[:12]
    d = STORE / model_id
    d.mkdir()
    ifc = d / "model.ifc"
    f.save(ifc)
    try:
        result = open_model(model_id, ifc)
    except Exception as e:  # not a readable IFC file
        shutil.rmtree(d, ignore_errors=True)
        app.logger.warning("conversion failed: %s", e)
        return {"error": "This file could not be read as IFC."}, 422
    prune()
    return result, 201


@app.get("/api/models/<model_id>/model.glb")
def glb(model_id):
    return send_file(model_dir(model_id) / "model.glb", mimetype="model/gltf-binary")


@app.get("/api/models/<model_id>/elements/<guid>")
def element(model_id, guid):
    try:
        return properties(str(model_dir(model_id) / "model.ifc"), guid)
    except RuntimeError:
        return {"error": "No element with that GUID."}, 404


@app.errorhandler(413)
def too_large(_):
    return {"error": "The file is larger than 30 MB."}, 413


if __name__ == "__main__":
    app.run(port=int(os.environ.get("PORT", 5000)), debug=True)
