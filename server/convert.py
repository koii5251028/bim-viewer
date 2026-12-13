# Turn an IFC file into (1) a GLB the browser can draw and (2) a light
# list of building elements. Every element becomes its own mesh named by
# its GlobalId (GUID), so a click in the viewer maps straight back to IFC.
import os
import numpy as np
import trimesh
import ifcopenshell
import ifcopenshell.geom
import ifcopenshell.util.element as eutil


def convert(ifc_path, glb_path):
    model = ifcopenshell.open(ifc_path)

    settings = ifcopenshell.geom.settings()
    settings.set("use-world-coords", True)  # place every element where it sits in the building

    scene = trimesh.Scene()
    elements = []
    # worker processes for the geometry; keep it at 1 on a small free server
    threads = int(os.environ.get("IFC_THREADS", "1"))
    it = ifcopenshell.geom.iterator(settings, model, threads)
    if it.initialize():
        while True:
            shape = it.get()
            el = model.by_id(shape.id)
            geo = shape.geometry
            verts = np.array(geo.verts, dtype=np.float64).reshape(-1, 3)
            faces = np.array(geo.faces, dtype=np.int64).reshape(-1, 3)
            if len(faces):
                # IFC is Z-up; three.js is Y-up. Swap axes: (x, y, z) -> (x, z, -y)
                verts = verts[:, [0, 2, 1]] * np.array([1, 1, -1])
                mesh = trimesh.Trimesh(verts, faces, process=False)
                mesh.visual.face_colors = face_colors(geo, len(faces))
                scene.add_geometry(mesh, node_name=el.GlobalId, geom_name=el.GlobalId)
                elements.append({**summary(el), **metrics(mesh)})
            if not it.next():
                break

    scene.export(glb_path)
    return {"schema": model.schema, "elements": elements}


def face_colors(geo, n_faces):
    """One RGBA colour per triangle, from the IFC surface styles."""
    colors = np.tile([200, 200, 200, 255], (n_faces, 1))
    mats, ids = geo.materials, list(geo.material_ids)
    for i, m in enumerate(mats):
        d = m.diffuse
        rgb = [int(255 * c) for c in (d.r(), d.g(), d.b())] if hasattr(d, "r") else [int(255 * c) for c in d]
        alpha = int(255 * (1 - (m.transparency or 0)))
        for f, mid in enumerate(ids):
            if mid == i:
                colors[f] = rgb + [alpha]
    return colors


def metrics(mesh):
    """Numbers the viewer can colour a heatmap by (metres, m², m³)."""
    return {
        "area": round(float(mesh.area), 3),
        "volume": round(abs(float(mesh.volume)), 3) if mesh.is_watertight else None,
        "top": round(float(mesh.bounds[1][1]), 3),  # highest point, metres above the origin
    }


def summary(el):
    storey = eutil.get_container(el)
    return {
        "guid": el.GlobalId,
        "type": el.is_a(),
        "name": el.Name or "",
        "storey": storey.Name if storey else "",
    }


def properties(ifc_path, guid):
    """Every property set of one element, plus its basic attributes."""
    model = ifcopenshell.open(ifc_path)
    el = model.by_guid(guid)
    info = summary(el)
    info["psets"] = eutil.get_psets(el)
    return info
