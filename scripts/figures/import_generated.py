"""
Makes a figure the face-off can load out of a generated 3D model, instead of out of the base body and one photograph.

  blender -b -P scripts/figures/import_generated.py -- \
      --fighter scripts/figures/fighters/<id>.json \
      --glb C:/dev/fighters_3d/<id>/<id>.glb \
      --base "<...>/Godot - UE/Superhero_Male_FullBody.gltf" \
      --repo . --work <scratch dir> [--renders <dir>] [--stage fit|all]

The generated model comes from scripts/figures/colab/fighters_to_3d.ipynb (TRELLIS):
one textured mesh, no skeleton, in TRELLIS's unit cube, facing whichever way the
model chose (its <id>-meta.json records which). This script:

  1. imports it, turns it to face -Y like the base body, scales it to the fighter's
     stated height and stands its feet on the origin, drops loose fragments;
  2. subdivides it once (the generator's 5k faces show their facets) and decimates it
     back to the triangle budget, less the gloves';
  3. lowers the base body's arms (held to 72 degrees, so they still stand clear of its
     own hips), then bends the base body and its skeleton onto the generated figure's
     front silhouette with a thin-plate spline through about thirty matched points; an
     arm the generator fused to the hip borrows the other side's points, mirrored;
  4. copies the skin weights from the bent base body (nearest surface), fingers folded
     into the hand, then moves the hand bones onto the generated fist (fit_hand) and
     separates the arms from the body below the armpits (separate_arms): every vertex
     is arm or body, the mesh is split between them and each side capped, and where a
     fist lay against the hip the surface is relaxed and repainted;
  5. puts the photograph back on the face and chest and evens the unseen skin
     (retexture.py; --photo none leaves the generated texture as it was);
  6. adds the corner-coloured gloves as closed shells (kit.py), bakes the written clips
     (motion.py: Idle, StepIn, Stare, StepBack) and exports
     public/face-off/figures/<id>.glb with the same exporter settings as build_figure.py,
     so lib/figures.ts and components/face-off/figure.ts load it unchanged.

What to look at per fighter (learnt on the first two):
  - FACING. The notebook guesses the front by matching renders to the input picture.
    If the figure comes in backwards or sideways, pass --front-yaw <degrees> (the yaw in
    TRELLIS's z-up frame that faces the camera; the meta file's front_yaw_deg is the default).
  - THE SILHOUETTE FIT. Run with --stage fit and look at <work>/<id>-fit-before.png and
    -fit-after.png (base red, generated green, matched points white). Every dropped or
    mirrored feature is logged. FIGURE_DEBUG=<dir> also writes arm-classes.png, the
    front view coloured body (green), arm (red, blue) and untouched (grey): a fist that
    comes out green will stay on the hip in the guard.
  - THE GUARD. Render the Stare clip from the front and close to the hands (--renders):
    the arms leaving the hips is where a bad fit shows.
  - THE PHOTOGRAPH FIT. Logged as overlap of the cut-out and the silhouette, body and
    head (about 0.9 and 0.83-0.9 on the first two). Much lower and the eyes will not land.
  - Per-fighter switches live in fighters/<id>.json under "generated": hair_down (hair
    behind the neck onto the head), legs and arms (how far each is met by the chest's
    tone, default 0.5), photo (strength), shorts (how much the shorts are darkened),
    debug (writes where the photograph went, as a picture of the atlas).
  - MATERIAL. TRELLIS writes no metallic factor, which glTF reads as fully metallic;
    this script sets metallic 0 and roughness 0.55, like the skin of the hand-built ones.

Runs inside Blender 4.5's Python (bpy, numpy). Nothing here downloads anything.
"""
import argparse
import json
import math
import os
import sys

import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import figlib as F  # noqa: E402
import kit as K  # noqa: E402
import motion as M  # noqa: E402


def arguments():
    argv = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
    ap = argparse.ArgumentParser(prog="import_generated.py", description=__doc__.split("\n\n")[0])
    ap.add_argument("--fighter", required=True, help="scripts/figures/fighters/<id>.json (id, corner, height)")
    ap.add_argument("--glb", required=True, help="the generated model, <id>/<id>.glb from fighters_3d.zip")
    ap.add_argument("--base", required=True, help="Quaternius Superhero_Male_FullBody.gltf")
    ap.add_argument("--repo", default=".", help="repository root (for the default --out)")
    ap.add_argument("--work", required=True, help="scratch directory for the .blend, fit pictures and kit texture")
    ap.add_argument("--meta", help="the model's -meta.json (default: beside --glb)")
    ap.add_argument("--front-yaw", type=float, help="override: degrees, TRELLIS z-up yaw the figure faces")
    ap.add_argument("--tris", type=int, default=25000, help="triangle budget for the whole figure")
    ap.add_argument("--hair", type=float, default=0.0, help="metres of hair above the scalp, left out of the height")
    ap.add_argument("--arms", type=float, help="override: degrees the base arms are lowered from the T-pose")
    ap.add_argument("--gloves", type=int, default=1, help="1: add corner-coloured glove shells (kit.py)")
    ap.add_argument("--shorts", type=int, default=0, help="1: replace the generated shorts with a kit shell")
    ap.add_argument("--renders", help="directory for turntable and stare-down renders (Cycles, CPU: slow)")
    ap.add_argument("--stage", choices=["fit", "all"], default="all", help="fit: stop after the fit, write pictures and the .blend")
    ap.add_argument("--out", help="output GLB (default public/face-off/figures/<id>.glb)")
    ap.add_argument("--quality", type=int, default=92, help="WEBP quality for the texture")
    ap.add_argument("--subdivide", type=int, default=1, help="1: one level of smoothing subdivision before decimating to the budget")
    ap.add_argument("--photo", help="the photograph the model was made from, with its cut-out in alpha (default <id>-fullbody-rgba.png beside --glb; 'none' to leave the texture as generated)")
    return ap.parse_args(argv)


# --- the generated mesh --------------------------------------------------------------------


def import_generated(path, log):
    before = set(bpy.data.objects)
    bpy.ops.import_scene.gltf(filepath=path, merge_vertices=True)
    new = [o for o in bpy.data.objects if o not in before]
    meshes = [o for o in new if o.type == "MESH"]
    if not meshes:
        raise SystemExit(f"{path} has no mesh in it")
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    gen = bpy.context.view_layer.objects.active
    # Unparent from any empty the importer made, keeping where it is, then bake the transform into the vertices.
    world = gen.matrix_world.copy()
    gen.parent = None
    gen.matrix_world = world
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    for o in new:
        if o is not gen and o.name in bpy.data.objects:
            bpy.data.objects.remove(o)
    gen.name = "Generated"
    log(f"imported {len(gen.data.vertices)} vertices, {tris(gen)} triangles")
    return gen


def activate(obj):
    """Makes `obj` the one selected, active object: mode switches and operators act on it."""
    if bpy.context.object and bpy.context.object.mode != "OBJECT":
        bpy.ops.object.mode_set(mode="OBJECT")
    bpy.ops.object.select_all(action="DESELECT")
    obj.select_set(True)
    bpy.context.view_layer.objects.active = obj


def tris(obj):
    return sum(len(p.vertices) - 2 for p in obj.data.polygons)


def into_body_space(gen, body):
    """Expresses the generated vertices in the base body's local space, the space figlib works in (z up, metres)."""
    inv = np.array(body.matrix_world.inverted())
    co = F.coords(gen)
    co = co @ inv[:3, :3].T + inv[:3, 3]
    F.set_coords(gen, co)
    gen.parent = body.parent
    gen.matrix_parent_inverse = body.matrix_parent_inverse.copy()
    gen.matrix_basis = body.matrix_basis.copy()


def face_minus_y(gen, yaw_deg):
    """TRELLIS's z-up frame is Blender's after the glTF import. Its front (sin yaw, cos yaw, 0) is turned to -Y."""
    yaw = math.radians(yaw_deg)
    current = math.atan2(math.cos(yaw), math.sin(yaw))
    turn = -math.pi / 2 - current
    c, s = math.cos(turn), math.sin(turn)
    co = F.coords(gen)
    x, y = co[:, 0].copy(), co[:, 1].copy()
    co[:, 0], co[:, 1] = c * x - s * y, s * x + c * y
    F.set_coords(gen, co)


def drop_fragments(gen, keep=0.01, log=print):
    """Removes loose pieces under 1% of the vertices: floaters the generator leaves round a figure."""
    bpy.ops.object.select_all(action="DESELECT")
    gen.select_set(True)
    bpy.context.view_layer.objects.active = gen
    total = len(gen.data.vertices)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.separate(type="LOOSE")
    bpy.ops.object.mode_set(mode="OBJECT")
    parts = list(bpy.context.selected_objects)
    small = [p for p in parts if len(p.data.vertices) < keep * total]
    for p in small:
        bpy.data.objects.remove(p)
    parts = [p for p in parts if p.name in bpy.data.objects]
    bpy.ops.object.select_all(action="DESELECT")
    for p in parts:
        p.select_set(True)
    biggest = max(parts, key=lambda p: len(p.data.vertices))
    bpy.context.view_layer.objects.active = biggest
    if len(parts) > 1:
        bpy.ops.object.join()
    biggest.name = "Generated"
    if small:
        log(f"dropped {len(small)} loose fragment(s)")
    return biggest


def stand(gen, height, hair, body, log):
    """Scales to the stated height (plus any hair), stands the feet on z=0, centres it over the base body's hips."""
    co = F.coords(gen)
    span = co[:, 2].max() - co[:, 2].min()
    co *= (height + hair) / span
    co[:, 2] -= co[:, 2].min()
    band = (co[:, 2] > 0.45 * height) & (co[:, 2] < 0.65 * height)
    base = F.coords(body)
    base_band = (base[:, 2] > 0.45 * height) & (base[:, 2] < 0.65 * height)
    co[:, 0] -= np.median(co[band, 0])
    co[:, 1] += np.mean(base[base_band, 1]) - np.mean(co[band, 1])
    F.set_coords(gen, co)
    log(f"scaled by {(height + hair) / span:.3f} to {height + hair:.3f}m")


def subdivide(gen, log):
    """One level of Catmull-Clark: the generator's 5k faces show their facets at the shoulders and the skull. UVs are carried straight, not smoothed, or every atlas seam would crawl."""
    activate(gen)
    mod = gen.modifiers.new("subdivide", "SUBSURF")
    mod.levels = 1
    mod.render_levels = 1
    mod.uv_smooth = "NONE"
    mod.boundary_smooth = "ALL"
    have = tris(gen)
    bpy.ops.object.modifier_apply(modifier=mod.name)
    log(f"subdivided {have} -> {tris(gen)} triangles")


def decimate(gen, budget, log):
    have = tris(gen)
    if have <= budget:
        log(f"{have} triangles, within {budget}: not decimated")
        return
    bpy.ops.object.select_all(action="DESELECT")
    gen.select_set(True)
    bpy.context.view_layer.objects.active = gen
    mod = gen.modifiers.new("decimate", "DECIMATE")
    mod.decimate_type = "COLLAPSE"
    mod.ratio = budget / have * 0.98
    mod.use_collapse_triangulate = True
    bpy.ops.object.modifier_apply(modifier=mod.name)
    log(f"decimated {have} -> {tris(gen)} triangles")


# --- the front silhouette -------------------------------------------------------------------


class Silhouette:
    """The mesh seen straight from the front (-Y), rasterised: metres in, pixels out, and back."""

    def __init__(self, obj, height, size=512, coords=None):
        co = F.coords(obj) if coords is None else coords
        mesh = obj.data
        mesh.calc_loop_triangles()
        tv = np.empty(len(mesh.loop_triangles) * 3, dtype=np.int32)
        mesh.loop_triangles.foreach_get("vertices", tv)
        tv = tv.reshape(-1, 3)
        self.h, self.size = height, size
        self.span = 1.15 * height
        self.lift = 0.05 * height
        xy = np.stack([(co[:, 0] + self.span / 2) / self.span, (co[:, 2] + self.lift) / self.span], axis=1)
        owner, _, _ = F.raster(xy[tv], size)
        self.mask = owner >= 0
        self.px = self.span / size

    def row(self, z):
        return int(np.clip(self.size - 1 - math.floor((z + self.lift) / self.span * self.size), 0, self.size - 1))

    def x(self, col):
        return (col + 0.5) / self.size * self.span - self.span / 2

    def z(self, row):
        return (self.size - 1 - row + 0.5) / self.size * self.span - self.lift

    def runs(self, z):
        m = self.mask[self.row(z)].astype(np.int8)
        d = np.diff(np.concatenate([[0], m, [0]]))
        starts, ends = np.nonzero(d == 1)[0], np.nonzero(d == -1)[0] - 1
        return [(self.x(a), self.x(b)) for a, b in zip(starts, ends)]


def containing(runs, x):
    return next((r for r in runs if r[0] <= x <= r[1]), None)


def silhouette_features(sil, log, tag):
    """Named points on the front silhouette, (x, z) in metres. Missing ones are left out and logged."""
    h = sil.h
    f = {}
    rows = np.nonzero(sil.mask.any(axis=1))[0]
    if len(rows) == 0:
        raise SystemExit(f"{tag}: empty silhouette")
    top = sil.z(rows[0])
    f["top"] = (0.0, top)
    band = sil.mask[sil.row(0.6 * h) : sil.row(0.5 * h) + 1]
    cols = np.nonzero(band)[1]
    cx = sil.x(int(np.median(cols))) if len(cols) else 0.0
    step = sil.px

    crotch = None
    for z in np.arange(0.30 * h, 0.62 * h, step):
        if containing(sil.runs(z), cx):
            crotch = z
            break
    if crotch is None:
        raise SystemExit(f"{tag}: could not find the crotch on the silhouette (is the figure standing upright and facing -Y?)")
    f["crotch"] = (cx, crotch)

    def legs(z):
        runs = sil.runs(z)
        both = containing(runs, cx)
        if both:
            return (both[0], cx), (cx, both[1])
        left = max((r for r in runs if r[1] < cx), key=lambda r: r[1], default=None)
        right = min((r for r in runs if r[0] > cx), key=lambda r: r[0], default=None)
        return left, right

    for name, z in (("knee", 0.55 * crotch), ("ankle", 0.12 * crotch), ("foot", 0.02 * h)):
        left, right = legs(z)
        if left and right:
            f[f"{name}_n"] = ((left[0] + left[1]) / 2, z)
            f[f"{name}_p"] = ((right[0] + right[1]) / 2, z)
            if name == "knee":
                f["knee_out_n"] = (left[0], z)
                f["knee_out_p"] = (right[1], z)

    neck_z, neck = None, None
    for z in np.arange(0.78 * h, min(0.93 * h, top - 0.05 * h), step):
        r = containing(sil.runs(z), cx)
        if r and (neck is None or r[1] - r[0] < neck[1] - neck[0]):
            neck_z, neck = z, r
    if neck:
        f["neck_n"], f["neck_p"] = (neck[0], neck_z), (neck[1], neck_z)
        r = containing(sil.runs(top - 0.07 * h), cx)
        if r:
            f["head_n"], f["head_p"] = (r[0], top - 0.07 * h), (r[1], top - 0.07 * h)
        shoulder_z, shoulder = None, None
        for z in np.arange(neck_z - 0.10 * h, neck_z - 0.02 * h, step):
            r = containing(sil.runs(z), cx)
            if r and (shoulder is None or r[1] - r[0] > shoulder[1] - shoulder[0]):
                shoulder_z, shoulder = z, r
        if shoulder:
            f["shoulder_n"], f["shoulder_p"] = (shoulder[0], shoulder_z), (shoulder[1], shoulder_z)

            for side, sign in (("n", -1), ("p", 1)):
                pit = None
                hand = None
                arm_top = None
                for z in np.arange(shoulder_z, crotch - 0.12 * h, -step):
                    runs = sil.runs(z)
                    torso = containing(runs, cx)
                    if torso is None:
                        break
                    beside = [r for r in runs if (r[0] > torso[1] if sign > 0 else r[1] < torso[0])]
                    beside = [r for r in beside if abs((r[0] + r[1]) / 2 - cx) < 0.35 * h]
                    arm = (min(beside, key=lambda r: r[0]) if sign > 0 else max(beside, key=lambda r: r[1])) if beside else None
                    if arm and pit is None:
                        pit = (torso[1] if sign > 0 else torso[0], z)
                        arm_top = ((arm[0] + arm[1]) / 2, z)
                    if pit is not None:
                        if arm:
                            hand = ((arm[0] + arm[1]) / 2, z)
                        elif hand and z < hand[1] - 3 * step:
                            break
                if pit and hand and arm_top and hand[1] < pit[1] - 0.12 * h:
                    f[f"pit_{side}"] = pit
                    f[f"arm_top_{side}"] = arm_top
                    f[f"hand_{side}"] = hand
                    mid_z = (arm_top[1] + hand[1]) / 2
                    runs = sil.runs(mid_z)
                    torso = containing(runs, cx)
                    beside = [r for r in runs if torso and (r[0] > torso[1] if sign > 0 else r[1] < torso[0])]
                    if beside:
                        arm = min(beside, key=lambda r: r[0]) if sign > 0 else max(beside, key=lambda r: r[1])
                        f[f"elbow_{side}"] = ((arm[0] + arm[1]) / 2, mid_z)
                    waist_z = crotch + 0.6 * (pit[1] - crotch)
                    torso = containing(sil.runs(waist_z), cx)
                    if torso and torso[1] - torso[0] < 0.3 * h:
                        f[f"waist_{side}"] = (torso[1] if sign > 0 else torso[0], waist_z)
                else:
                    log(f"{tag}: the {'+x' if sign > 0 else '-x'} arm never separates from the body; arm points left out")
    hip = containing(sil.runs(crotch + 0.05 * h), cx)
    if hip and hip[1] - hip[0] < 0.3 * h:
        f["hip_n"], f["hip_p"] = (hip[0], crotch + 0.05 * h), (hip[1], crotch + 0.05 * h)
    return f


def mirror_missing(f, log, tag):
    """An arm fused to the hip on one side borrows the other side's arm points, mirrored about the crotch: a thin-plate spline with one arm unpinned swings that arm wide."""
    cx = f["crotch"][0]
    for name in ("pit", "arm_top", "hand", "elbow", "waist"):
        for have, want in (("n", "p"), ("p", "n")):
            if f"{name}_{have}" in f and f"{name}_{want}" not in f:
                x, z = f[f"{name}_{have}"]
                f[f"{name}_{want}"] = (2 * cx - x, z)
                log(f"{tag}: '{name}_{want}' mirrored from the other side")
    return f


def arm_angle(f):
    """Degrees the arms hang below horizontal, from the silhouette: the base body's rest arms are lowered to match."""
    angles = []
    for side in ("n", "p"):
        if f"arm_top_{side}" in f and f"hand_{side}" in f:
            (x0, z0), (x1, z1) = f[f"arm_top_{side}"], f[f"hand_{side}"]
            angles.append(90 - math.degrees(math.atan2(abs(x1 - x0), abs(z0 - z1))))
    return float(np.clip(np.mean(angles), 45, 85)) if angles else None


def fit_picture(path, a, b, fa, fb):
    """Base silhouette in red, generated in green, matched points in white."""
    img = np.zeros(a.mask.shape + (3,), dtype=np.float32)
    img[..., 0] = a.mask * 0.8
    img[..., 1] = b.mask * 0.8
    for feats, sil in ((fa, a), (fb, b)):
        for x, z in feats.values():
            r, c = sil.row(z), int(np.clip((x + sil.span / 2) / sil.span * sil.size, 0, sil.size - 1))
            img[max(r - 2, 0) : r + 3, max(c - 2, 0) : c + 3] = 1
    F.save_image(path, img)


def bend_base(arm, body, src, dst, log):
    """Moves the base body and its bones by the thin-plate spline taking its silhouette points onto the generated ones (x and z; depth untouched)."""
    keys = sorted(set(src) & set(dst))
    a = np.array([src[k] for k in keys])
    b = np.array([dst[k] for k in keys])
    warp = F.Warp(a, b, smooth=1e-5)
    co = F.coords(body)
    moved = co.copy()
    moved[:, [0, 2]] = warp(co[:, [0, 2]])
    F.set_coords(body, moved)
    activate(arm)
    bpy.ops.object.mode_set(mode="EDIT")
    shift = 0.0
    for eb in arm.data.edit_bones:
        roll = eb.roll
        for end in ("head", "tail"):
            p = getattr(eb, end)
            q = warp(np.array([[p.x, p.z]]))[0]
            shift = max(shift, math.hypot(q[0] - p.x, q[1] - p.z))
            setattr(eb, end, (q[0], p.y, q[1]))
        eb.roll = roll
    bpy.ops.object.mode_set(mode="OBJECT")
    log(f"bent the base onto {len(keys)} points: {', '.join(keys)}; largest bone move {shift * 100:.1f}cm")
    return shift


# --- skinning ------------------------------------------------------------------------------------

FINGERS = ("thumb_", "index_", "middle_", "ring_", "pinky_")


def transfer_weights(body, gen, arm, log):
    F.reset_pose(arm)
    activate(gen)
    gen.vertex_groups.clear()
    for g in body.vertex_groups:
        gen.vertex_groups.new(name=g.name)
    bpy.ops.object.select_all(action="DESELECT")
    gen.select_set(True)
    bpy.context.view_layer.objects.active = gen
    mod = gen.modifiers.new("weights", "DATA_TRANSFER")
    mod.object = body
    mod.use_vert_data = True
    mod.data_types_verts = {"VGROUP_WEIGHTS"}
    mod.vert_mapping = "POLYINTERP_NEAREST"
    mod.layers_vgroup_select_src = "ALL"
    mod.layers_vgroup_select_dst = "NAME"
    bpy.ops.object.modifier_apply(modifier=mod.name)

    # Fingers into the hand: the motion still curls the finger bones, and nothing follows them.
    names = [g.name for g in gen.vertex_groups]
    for side in ("l", "r"):
        hand = gen.vertex_groups.get(f"hand_{side}")
        doomed = [gen.vertex_groups[n] for n in names if n.startswith(FINGERS) and n.endswith(f"_{side}")]
        index = {g.index for g in doomed}
        for v in gen.data.vertices:
            extra = sum(g.weight for g in v.groups if g.group in index)
            if extra > 0 and hand is not None:
                hand.add([v.index], extra, "ADD")
        for g in doomed:
            gen.vertex_groups.remove(g)
    bpy.ops.object.vertex_group_clean(group_select_mode="ALL", limit=0.01)
    bpy.ops.object.vertex_group_limit_total(group_select_mode="ALL", limit=4)
    bpy.ops.object.vertex_group_normalize_all(group_select_mode="ALL", lock_active=False)
    unweighted = sum(1 for v in gen.data.vertices if not v.groups)
    if unweighted:
        log(f"WARNING: {unweighted} vertices took no weight and will not move")
    for m in list(gen.modifiers):
        gen.modifiers.remove(m)
    mod = gen.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    gen.parent = arm
    log(f"weights copied: {len(gen.vertex_groups)} bones")


def write_weights(gen, w, names):
    """Replaces every vertex group's weights with the dense (verts, bones) array, at most four bones a vertex."""
    w = w.copy()
    if w.shape[1] > 4:
        fifth = np.sort(w, axis=1)[:, -5][:, None]
        w[w <= fifth] = 0
    w /= np.maximum(w.sum(axis=1, keepdims=True), 1e-9)
    for i, name in enumerate(names):
        g = gen.vertex_groups[name]
        g.remove(list(range(len(gen.data.vertices))))
        nz = np.nonzero(w[:, i] > 0.005)[0]
        for v in nz:
            g.add([int(v)], float(w[v, i]), "REPLACE")


def segment_distance(p, a, b):
    ab = b - a
    t = np.clip(((p - a) @ ab) / max(ab @ ab, 1e-12), 0, 1)
    return np.linalg.norm(p - (a + t[:, None] * ab), axis=1)


def arm_divide(sil, f, side, sign, h):
    """Per height, the x between the arm and the body on one side of the front silhouette, where they are apart."""
    cx = f["crotch"][0]
    top, bottom = f[f"pit_{side}"][1], f[f"hand_{side}"][1] - 0.1 * h
    zs = np.arange(bottom, top, sil.px)
    out = np.full(len(zs), np.nan)
    for i, z in enumerate(zs):
        runs = sil.runs(z)
        torso = containing(runs, cx)
        if not torso:
            continue
        beside = [r for r in runs if (r[0] > torso[1] if sign > 0 else r[1] < torso[0]) and abs((r[0] + r[1]) / 2 - cx) < 0.35 * h]
        if beside:
            arm_run = min(beside, key=lambda r: r[0]) if sign > 0 else max(beside, key=lambda r: r[1])
            out[i] = (torso[1] + arm_run[0]) / 2 if sign > 0 else (torso[0] + arm_run[1]) / 2
    return zs, out


def fit_hand(arm, co, f, h, divide, side, sign, s, log):
    """
    Moves the hand's bones onto the generated fist. The silhouette fit pins the hand where
    the arm last stands clear of the hip, which with a fist against the thigh is the wrist
    or above, so the base's hand ends up a hand's length too high: the fist then takes the
    thigh's weight and stays behind when the guard comes up. The forearm is found clear of
    the body, its line followed down, and the fist is what lies on that line below it.
    """
    zs, d = divide
    hand_z = f[f"hand_{side}"][1]
    boundary = np.interp(co[:, 2], zs, d)
    clear = ((co[:, 0] - boundary) * sign > 0) & (co[:, 2] > hand_z) & (co[:, 2] < hand_z + 0.12 * h)
    if clear.sum() < 30:
        log(f"{side}: too little forearm clear of the body to find the fist; hand bones left where the fit put them")
        return
    centre = co[clear].mean(axis=0)
    _, _, vt = np.linalg.svd(co[clear] - centre, full_matrices=False)
    axis = vt[0] if vt[0][2] < 0 else -vt[0]  # pointing down the arm
    t = (co - centre) @ axis
    off = np.linalg.norm(co - centre - t[:, None] * axis, axis=1)
    lowest = co[clear][:, 2].min()
    fist = (off < 0.045 * h) & (co[:, 2] < lowest + 0.02 * h) & (co[:, 2] > lowest - 0.11 * h) & ((co[:, 0] - boundary) * sign > -0.03 * h)
    if fist.sum() < 20:
        log(f"{side}: no fist found below the forearm; hand bones left where the fit put them")
        return
    bottom = co[fist][:, 2].min()
    fist_centre = co[fist].mean(axis=0)
    # The wrist: on the forearm's line, a fist's height above the fist's lowest point.
    tw = ((fist_centre - centre) @ axis) - 0.045 * h
    wrist = centre + tw * axis
    activate(arm)
    bpy.ops.object.mode_set(mode="EDIT")
    eb = arm.data.edit_bones
    old = eb[f"hand_{s}"].head.copy()
    delta = wrist - np.array(old)
    eb[f"lowerarm_{s}"].tail = tuple(wrist)

    def shift(bone):
        roll = bone.roll
        bone.head = tuple(np.array(bone.head) + delta)
        bone.tail = tuple(np.array(bone.tail) + delta)
        bone.roll = roll
        for child in bone.children:
            shift(child)

    hand = eb[f"hand_{s}"]
    for child in hand.children:
        shift(child)
    roll = hand.roll
    hand.tail = tuple(np.array(hand.tail) + delta)
    hand.head = tuple(wrist)
    hand.roll = roll
    bpy.ops.object.mode_set(mode="OBJECT")
    log(f"{side}: hand bones moved {np.linalg.norm(delta) * 100:.1f}cm onto the fist ({int(fist.sum())} vertices, lowest at {bottom:.3f}m)")


def separate_arms(gen, arm, sil, f, h, log):
    """
    An arm hanging close to the body takes some of the hip's weight by nearest surface, and
    the hip some of the arm's: raised into a guard, a sheet of skin stretches from the
    glove to the hip. Below the armpit, each vertex is either arm or body, decided on the
    front silhouette (where an arm is fused to the hip, by the other side's gap, mirrored);
    an arm vertex keeps only arm bones and a body vertex none. The faces that bridge the
    two are cut and the holes closed, so the arm comes away clean.
    """
    names = [g.name for g in gen.vertex_groups]
    w = F.weights(gen, names)
    co = F.coords(gen)
    cx = f["crotch"][0]
    bones = arm.data.bones
    left_sign = 1 if bones["hand_l"].head_local.x > 0 else -1
    divides = {}
    for side, sign in (("n", -1), ("p", 1)):
        divides[sign] = arm_divide(sil, f, side, sign, h)
    raw = dict(divides)
    for sign in (-1, 1):
        zs, d = raw[sign]
        oz, od = raw[-sign]
        miss = np.isnan(d)
        om = ~np.isnan(od) if od is not None else None
        if miss.any() and om is not None and om.any():
            fill = np.interp(zs, oz[om], 2 * cx - od[om], left=np.nan, right=np.nan)
            # Mirrored where the other side has a gap at this height; otherwise carried from this side's own nearest gap.
            d = np.where(miss & ~np.isnan(fill), fill, d)
        good = ~np.isnan(d)
        if not good.any():
            log(f"WARNING: no gap between arm and body on the {'+x' if sign > 0 else '-x'} side; arm weights left as copied")
            divides[sign] = None
            continue
        d = np.interp(zs, zs[good], d[good])
        divides[sign] = (zs, F.blur(d[:, None], 3)[:, 0] if len(d) > 8 else d)
        log(f"{'+x' if sign > 0 else '-x'} side: gap found at {int(good.sum())} of {len(d)} heights ({int((~np.isnan(divides[sign][1])).sum())} after filling)")

    for sign in (-1, 1):
        if divides[sign] is not None:
            fit_hand(arm, co, f, h, divides[sign], "p" if sign > 0 else "n", sign, "l" if sign == left_sign else "r", log)
    bones = arm.data.bones

    klass = np.zeros(len(co), dtype=np.int8)  # 0 untouched, 1 body, 2 arm on -x, 3 arm on +x
    for sign in (-1, 1):
        if divides[sign] is None:
            continue
        zs, d = divides[sign]
        side = "p" if sign > 0 else "n"
        pit_z = f[f"pit_{side}"][1] - 0.03 * h
        lateral = (co[:, 0] - cx) * sign > 0
        in_band = (co[:, 2] < pit_z) & lateral
        boundary = np.interp(co[:, 2], zs, d)
        is_arm = in_band & (co[:, 2] > zs[0]) & ((co[:, 0] - boundary) * sign > 0)
        # Below the wrist the fist sits against the thigh: only what is near the hand bone is hand.
        s = "l" if sign == left_sign else "r"
        wrist = np.array(bones[f"hand_{s}"].head_local)
        low = co[:, 2] < f[f"hand_{side}"][1]
        knuckle = np.array(bones[f"middle_02_{s}"].head_local)
        # The fist curls in past the forearm's gap, so there it is the nearer of hand and thigh, by distance to the bones.
        d_hand = segment_distance(co, wrist, knuckle)
        d_thigh = segment_distance(co, np.array(bones[f"thigh_{s}"].head_local), np.array(bones[f"thigh_{s}"].tail_local))
        fist = in_band & low & (co[:, 2] > zs[0]) & (d_hand < 0.08 * h) & (d_hand < 1.0 * d_thigh)
        is_arm = (is_arm & ~low) | fist
        klass[is_arm] = 3 if sign > 0 else 2
        klass[in_band & ~is_arm] = 1
    klass = split_bridges(gen, klass, log)
    w = F.weights(gen, names)
    co = F.coords(gen)

    arm_bones = {s: [n for n in names if n.startswith(("upperarm", "lowerarm", "hand")) and n.endswith(f"_{s}")] for s in ("l", "r")}
    all_arm = set(arm_bones["l"]) | set(arm_bones["r"])
    allowed_arm = {}
    for s in ("l", "r"):
        sign = left_sign if s == "l" else -left_sign
        allowed_arm[3 if sign > 0 else 2] = arm_bones[s]
    changed = 0
    for k, allowed in ((1, [n for n in names if n not in all_arm and not n.startswith("clavicle")]), (2, allowed_arm[2]), (3, allowed_arm[3])):
        rows = klass == k
        if not rows.any():
            continue
        keep = np.array([n in allowed for n in names])
        before = w[rows].copy()
        w[np.ix_(rows, ~keep)] = 0
        empty = rows & (w.sum(axis=1) < 1e-6)
        if empty.any():
            # Nothing allowed was copied here: the nearest allowed bone takes it.
            cand = [n for n in allowed if n in bones]
            dist = np.stack([segment_distance(co[empty], np.array(bones[n].head_local), np.array(bones[n].tail_local)) for n in cand], axis=1)
            for j, v in enumerate(np.nonzero(empty)[0]):
                w[v, names.index(cand[int(np.argmin(dist[j]))])] = 1
        changed += int((np.abs(w[rows] - before).sum(axis=1) > 0.01).sum())
    if os.environ.get("FIGURE_DEBUG"):
        img = np.zeros((600, 400, 3))
        colours = np.array([[0.4, 0.4, 0.4], [0.2, 0.8, 0.2], [0.9, 0.2, 0.2], [0.2, 0.3, 0.9]])
        r = np.clip((h * 1.02 - co[:, 2]) / (h * 1.04) * 600, 0, 599).astype(int)
        c = np.clip((co[:, 0] - cx) / (h * 0.7) * 400 + 200, 0, 399).astype(int)
        order = np.argsort(-co[:, 1])
        img[r[order], c[order]] = colours[klass[order]]
        F.save_image(os.path.join(os.environ["FIGURE_DEBUG"], "arm-classes.png"), img)
    write_weights(gen, w, names)
    log(f"arms separated from the body: {int((klass >= 2).sum())} arm and {int((klass == 1).sum())} body vertices below the armpits, {changed} reweighted")
    # Where a hand or forearm lay against the hip: the generator moulded the shorts round the
    # fist and painted the fist on the hip. Raised into a guard, both are left behind.
    near = np.full(len(co), np.inf)
    for s_ in ("l", "r"):
        for bone, reach in ((f"hand_{s_}", 0.075), (f"lowerarm_{s_}", 0.06)):
            b = bones[bone]
            tail = np.array(bones[f"middle_02_{s_}"].head_local) if bone.startswith("hand") else np.array(b.tail_local)
            near = np.minimum(near, segment_distance(co, np.array(b.head_local), tail) / (reach * h))
    contact = (klass == 1) & (near < 1)
    relax(gen, contact, log)
    return F.smoothstep(1.25, 0.8, near) * (klass == 1)


def relax(gen, chosen, log, rounds=12):
    """Smooths the chosen vertices towards their neighbours, the rest held: lumps where a fist was moulded into the hip go flat."""
    co = F.coords(gen)
    e = np.empty(len(gen.data.edges) * 2, dtype=np.int32)
    gen.data.edges.foreach_get("vertices", e)
    e = e.reshape(-1, 2)
    degree = np.zeros(len(co))
    np.add.at(degree, e[:, 0], 1)
    np.add.at(degree, e[:, 1], 1)
    for _ in range(rounds):
        total = np.zeros_like(co)
        np.add.at(total, e[:, 0], co[e[:, 1]])
        np.add.at(total, e[:, 1], co[e[:, 0]])
        mean = total / np.maximum(degree, 1)[:, None]
        co[chosen] = co[chosen] * 0.4 + mean[chosen] * 0.6
    F.set_coords(gen, co)
    log(f"relaxed {int(chosen.sum())} vertices where a hand lay against the body")


def boundary_loops(bm, tag):
    """The open edges as closed rings of vertices. At a vertex where two openings touch, the walk keeps to faces on the side it came from."""
    open_edges = {e for e in bm.edges if e.is_boundary}
    at = {}
    for e in open_edges:
        for v in e.verts:
            at.setdefault(v, []).append(e)
    rings = []
    while open_edges:
        e = open_edges.pop()
        side = e.link_faces[0][tag]
        start, v = e.verts
        ring = [start]
        while v is not start:
            ring.append(v)
            options = [x for x in at[v] if x in open_edges]
            if not options:
                break
            same = [x for x in options if x.link_faces[0][tag] == side]
            e = (same or options)[0]
            open_edges.discard(e)
            v = e.other_vert(v)
        if v is start:
            rings.append(ring)
    return rings


def split_bridges(gen, klass, log):
    """
    Where an arm touches the body below the armpit, the surface runs from one into the other.
    Each face is given to the side most of its corners are on, the mesh is split along the
    line between arm faces and body faces, and each side's opening is capped on its own, so
    the arm comes away from the hip clean and neither is left with a hole. Returns the
    classes of the vertices the split leaves.
    """
    import bmesh

    bm = bmesh.new()
    bm.from_mesh(gen.data)
    bm.verts.ensure_lookup_table()
    bm.faces.ensure_lookup_table()
    face_class = {}
    for face in bm.faces:
        ks = [int(klass[v.index]) for v in face.verts if klass[v.index]]
        face_class[face.index] = max(set(ks), key=ks.count) if ks else 0
    seam = []
    for edge in bm.edges:
        ks = {face_class[f.index] for f in edge.link_faces} - {0}
        if len(ks) > 1 and 1 in ks:
            seam.append(edge)
    tag = bm.faces.layers.int.new("side")
    for face in bm.faces:
        face[tag] = face_class[face.index]
    if not seam:
        bm.free()
        log("no arm touches the body")
        return klass
    bmesh.ops.split_edges(bm, edges=seam)
    bm.verts.index_update()

    def vertex_class(v):
        ks = {f[tag] for f in v.link_faces} - {0}
        return ks.pop() if len(ks) == 1 else (1 if 1 in ks else 0)

    uv = bm.loops.layers.uv.active
    deform = bm.verts.layers.deform.verify()
    loops = boundary_loops(bm, tag)
    made, slits = 0, 0

    def cap(ring):
        """A fan round a new vertex in the middle of an open ring, weighted as the ring is on average, so it bends with it."""
        centre = bm.verts.new(sum((v.co for v in ring), ring[0].co * 0) / len(ring))
        total = {}
        for v in ring:
            for group, weight in v[deform].items():
                total[group] = total.get(group, 0.0) + weight / len(ring)
        for group, weight in total.items():
            centre[deform][group] = weight
        near = next((f for v in ring for f in v.link_faces), None)
        spot = sum((l[uv].uv for l in near.loops), near.loops[0][uv].uv * 0) / len(near.loops)
        side = near[tag]
        # Wound against the faces already on the ring's edges, so the cap faces outwards with them.
        flip = False
        for a_, b_ in zip(ring, ring[1:]):
            edge = bm.edges.get((a_, b_))
            if edge is not None and edge.link_faces:
                flip = any(l.vert is a_ and l.link_loop_next.vert is b_ for f in edge.link_faces for l in f.loops)
                break
        for i, a_ in enumerate(ring):
            b_ = ring[(i + 1) % len(ring)]
            try:
                face = bm.faces.new((b_, a_, centre) if flip else (a_, b_, centre))
            except ValueError:
                continue
            face.smooth = True
            face[tag] = side
            for loop in face.loops:
                loop[uv].uv = spot

    for ring in loops:
        if len(ring) < 3:
            continue
        classes = [vertex_class(v) for v in ring]
        if len(set(classes) - {0}) <= 1:
            cap(ring)
            made += 1
            continue
        # A slit: one side arm, the other body, meeting at its ends. Each side is closed on its own.
        slits += 1
        n = len(ring)
        start = next(i for i in range(n) if classes[i] != classes[i - 1])
        ring = ring[start:] + ring[:start]
        classes = classes[start:] + classes[:start]
        runs, current = [], [0]
        for i in range(1, n):
            if classes[i] == classes[current[-1]]:
                current.append(i)
            else:
                runs.append(current)
                current = [i]
        runs.append(current)
        for run in runs:
            if classes[run[0]] == 0:
                continue
            # The run with the vertex either side of it, which its other half shares.
            idx = [(run[0] - 1) % n] + run + [(run[-1] + 1) % n]
            part = [ring[i] for i in idx]
            if len(set(part)) >= 3:
                cap(part)
                made += 1
    if os.environ.get("FIGURE_DEBUG"):
        left = [e for e in bm.edges if e.is_boundary]
        log(f"debug: {len(left)} open edges left after capping, at heights {sorted(round(e.verts[0].co.z, 2) for e in left)[:: max(1, len(left) // 12)]}")
    bm.verts.index_update()
    out = np.array([vertex_class(v) for v in bm.verts], dtype=np.int8)
    bm.faces.layers.int.remove(tag)
    bm.to_mesh(gen.data)
    bm.free()
    gen.data.update()
    log(f"split {len(seam)} edges where an arm touches the body; capped {made} openings ({slits} slits closed side by side)")
    return out


def hair_to_head(gen, base_back, f, h, log):
    """Hair that hangs behind the neck belongs to the head: weighted to the neck, it stays put while the head turns and tears."""
    names = [g.name for g in gen.vertex_groups]
    w = F.weights(gen, names)
    co = F.coords(gen)
    cx = f["crotch"][0]
    zs, back = base_back
    half = abs(f["head_p"][0] - f["head_n"][0]) / 2 if "head_p" in f else 0.08 * h
    shoulder = min(f.get("shoulder_n", (0, 0.8 * h))[1], f.get("shoulder_p", (0, 0.8 * h))[1])
    behind = co[:, 1] - np.interp(co[:, 2], zs, back)
    amount = F.smoothstep(0.008, 0.025, behind) * (np.abs(co[:, 0] - cx) < 0.9 * half) * F.smoothstep(shoulder, shoulder + 0.03 * h, co[:, 2])
    head = names.index("Head")
    w = w * (1 - amount[:, None])
    w[:, head] += amount
    write_weights(gen, w, names)
    log(f"hair behind the neck: {int((amount > 0.5).sum())} vertices moved onto the head")


def neck_back(body, f, h):
    """The bent base body's back of the neck, by height: where the skin is, behind which anything is hair."""
    co = F.coords(body)
    cx = f["crotch"][0]
    zs = np.linspace(0.75 * h, 0.95 * h, 40)
    out = []
    for z in zs:
        band = (np.abs(co[:, 2] - z) < 0.006 * h) & (np.abs(co[:, 0] - cx) < 0.04 * h)
        out.append(co[band, 1].max() if band.any() else np.nan)
    out = np.array(out)
    good = ~np.isnan(out)
    return zs, np.interp(zs, zs[good], out[good])


def skin_material(name, image_path, roughness):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(image_path)
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = 0
    bsdf.inputs["Specular IOR Level"].default_value = 0.35
    return mat


def fix_material(gen):
    """TRELLIS writes no metallic factor, which glTF reads as 1: skin must not be metal."""
    for slot in gen.material_slots:
        mat = slot.material
        if mat is None or not mat.use_nodes:
            continue
        bsdf = next((n for n in mat.node_tree.nodes if n.type == "BSDF_PRINCIPLED"), None)
        if bsdf:
            for link in list(bsdf.inputs["Metallic"].links) + list(bsdf.inputs["Roughness"].links):
                mat.node_tree.links.remove(link)
            bsdf.inputs["Metallic"].default_value = 0.0
            bsdf.inputs["Roughness"].default_value = 0.55
            bsdf.inputs["Specular IOR Level"].default_value = 0.35
        mat.name = "Skin"


def repaint(gen, cfg, args, f, h, log, contact=None):
    """The photograph onto the face and chest, the unseen skin evened (retexture.py), written back into the material."""
    import retexture as R

    photo = args.photo or os.path.join(os.path.dirname(args.glb), f"{cfg['id']}-fullbody-rgba.png")
    node = next(n for n in gen.material_slots[0].material.node_tree.nodes if n.type == "TEX_IMAGE" and n.image)
    source = os.path.join(args.work, f"{cfg['id']}-generated-texture.png")
    node.image.save(filepath=source)
    names = [g.name for g in gen.vertex_groups]
    out = os.path.join(args.work, f"{cfg['id']}-texture.png")
    R.retexture(gen, source, out, photo, F.weights(gen, names), names, f, h, cfg, log, contact=contact)
    node.image = bpy.data.images.load(out)
    node.image.name = f"{cfg['id']}-skin"


def dress(cfg, args, arm, gen, log):
    parts = []
    covered = []
    if args.shorts:
        shorts, under = K.make_shorts(cfg, arm, gen)
        parts.append(shorts)
        covered.append(under)
    if args.gloves:
        gloves, under = K.make_gloves(cfg, arm, gen, closed=True)
        parts.append(gloves)
        covered.append(under)
    if not parts:
        return gen
    K.uncover(gen, covered)
    kit_png = os.path.join(args.work, f"{cfg['id']}-kit.png")
    F.save_image(kit_png, K.kit_picture(cfg))
    kit = skin_material("Kit", kit_png, 0.85)
    for part in parts:
        part.data.materials.append(kit)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in [gen] + parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = gen
    bpy.ops.object.join()
    return gen


def main():
    args = arguments()
    with open(args.fighter) as f:
        cfg = json.load(f)
    os.makedirs(args.work, exist_ok=True)
    h = float(cfg["height"])
    log = lambda text: print(f"[{cfg['id']}] {text}", flush=True)  # noqa: E731

    meta_path = args.meta or os.path.splitext(args.glb)[0] + "-meta.json"
    meta = json.load(open(meta_path)) if os.path.exists(meta_path) else {}
    if args.front_yaw is not None:
        yaw = args.front_yaw
    elif "front_yaw_deg" in meta:
        yaw = float(meta["front_yaw_deg"])
        if meta.get("front_confidence", 2) < 1.15:
            log(f"WARNING: the notebook was unsure of the front ({meta.get('front_confidence')}); check the fit pictures")
    else:
        yaw = 0.0
        log(f"WARNING: no {meta_path}; assuming the figure faces TRELLIS's +Y (yaw 0). Pass --front-yaw if it comes out turned")

    # The base: armature, body; its eyes are not wanted (the generated head has its own, in the texture).
    arm, body, eyes = F.load_base(args.base)
    bpy.data.objects.remove(eyes)
    activate(arm)
    F.scale_all(arm, [body], h / F.coords(body)[:, 2].max())

    gen = import_generated(args.glb, log)
    into_body_space(gen, body)
    face_minus_y(gen, yaw)
    gen = drop_fragments(gen, log=log)
    stand(gen, h, args.hair, body, log)
    for poly in gen.data.polygons:
        poly.use_smooth = True
    budget = args.tris - (2500 if args.gloves else 0) - (3000 if args.shorts else 0)
    if args.subdivide:
        subdivide(gen, log)
    decimate(gen, budget, log)

    # Fit the base to the generated figure: arms first, then the silhouette.
    sil_gen = Silhouette(gen, h)
    f_gen = mirror_missing(silhouette_features(sil_gen, log, "generated"), log, "generated")
    # Measured on the generated figure, but held to 72: lower and the base's own arms touch its hips, lose their silhouette points, and the fit has nothing to pin them by.
    degrees = args.arms if args.arms is not None else min(arm_angle(f_gen) or 70.0, 72.0)
    log(f"lowering the base arms {degrees:.0f} degrees from the T-pose")
    activate(arm)
    F.rest_in_a_pose(arm, [body], body, degrees)
    sil_base = Silhouette(body, h)
    f_base = silhouette_features(sil_base, log, "base")
    for k in sorted(set(f_gen) ^ set(f_base)):
        log(f"feature '{k}' found on only one of the two; left out")
    needed = {"top", "crotch", "knee_n", "knee_p", "ankle_n", "ankle_p", "shoulder_n", "shoulder_p"}
    missing = needed - (set(f_gen) & set(f_base))
    if missing:
        raise SystemExit(f"cannot fit: {', '.join(sorted(missing))} not found on both silhouettes. Look at {args.work}/{cfg['id']}-fit-before.png")
    fit_picture(os.path.join(args.work, f"{cfg['id']}-fit-before.png"), sil_base, sil_gen, f_base, f_gen)
    shift = bend_base(arm, body, f_base, f_gen, log)
    if shift > 0.2 * h:
        log("WARNING: the fit moved a bone more than 20% of the height; the features probably mismatched. Check the fit pictures")
    # Depth: put the bent base's torso where the generated torso is.
    co_b, co_g = F.coords(body), F.coords(gen)
    zb = (co_b[:, 2] > 0.5 * h) & (co_b[:, 2] < 0.75 * h)
    zg = (co_g[:, 2] > 0.5 * h) & (co_g[:, 2] < 0.75 * h)
    dy = float(np.mean(co_g[zg, 1]) - np.mean(co_b[zb, 1]))
    co_b[:, 1] += dy
    F.set_coords(body, co_b)
    activate(arm)
    bpy.ops.object.mode_set(mode="EDIT")
    for eb in arm.data.edit_bones:
        roll = eb.roll
        eb.head.y += dy
        eb.tail.y += dy
        eb.roll = roll
    bpy.ops.object.mode_set(mode="OBJECT")
    sil_after = Silhouette(body, h)
    fit_picture(os.path.join(args.work, f"{cfg['id']}-fit-after.png"), sil_after, sil_gen, silhouette_features(sil_after, log, "base, bent"), f_gen)

    transfer_weights(body, gen, arm, log)
    back = neck_back(body, f_gen, h)
    bpy.data.objects.remove(body)
    contact = separate_arms(gen, arm, sil_gen, f_gen, h, log)
    tune = cfg.get("generated", {})
    if tune.get("hair_down"):
        hair_to_head(gen, back, f_gen, h, log)
    fix_material(gen)
    if args.photo != "none":
        repaint(gen, cfg, args, f_gen, h, log, contact)
    if args.stage == "fit":
        bpy.ops.wm.save_as_mainfile(filepath=os.path.join(args.work, f"{cfg['id']}-fit.blend"))
        log(f"fit written to {args.work}; rerun without --stage fit to finish")
        return

    activate(gen)
    figure = dress(cfg, args, arm, gen, log)
    figure.name = "Figure"
    figure.data.name = "Figure"
    for poly in figure.data.polygons:
        poly.use_smooth = True
    for attribute in list(figure.data.color_attributes):
        figure.data.color_attributes.remove(attribute)
    log(f"{F.strip_leaves(arm, figure)} bones, {tris(figure)} triangles")
    if tris(figure) > args.tris:
        log(f"WARNING: {tris(figure)} triangles is over the {args.tris} budget; lower --tris")

    corner = cfg["corner"]
    if args.renders:
        import views as V

        os.makedirs(args.renders, exist_ok=True)
        F.reset_pose(arm)
        V.render(args.renders, f"{cfg['id']}-gen-turn", h, names=["front", "three-quarter", "side", "back", "face", "face-three-quarter"], samples=32)
        rig = M.Rig(arm, h, mirror=(corner == "blue"))
        table = M.clips(M.STYLES[corner])
        for name, at in (("Idle", 0.0), ("StepIn", 0.5), ("Stare", 0.0)):
            seconds, pose = table[name]
            rig.apply(pose(at * seconds))
            offset = (0, -M.STEP * h / 1.85 if name == "Stare" else 0, 0)
            V.render(args.renders, f"{cfg['id']}-gen-{name}", h, names=[f"viewer-{corner}", f"open-{corner}", "front"], samples=16, size=(450, 800), modes=("arena",), offset=offset)
        F.reset_pose(arm)

    M.bake(arm, h, corner, log)
    for obj in list(bpy.data.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj)
    bpy.ops.wm.save_as_mainfile(filepath=os.path.join(args.work, f"{cfg['id']}-generated.blend"))
    out = args.out or os.path.join(args.repo, "public", "face-off", "figures", f"{cfg['id']}.glb")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    # The same exporter settings as build_figure.py: the browser's loader expects exactly this shape.
    bpy.ops.export_scene.gltf(
        filepath=out,
        export_format="GLB",
        export_image_format="WEBP",
        export_image_quality=args.quality,
        export_animations=True,
        export_animation_mode="ACTIONS",
        export_force_sampling=True,
        export_optimize_animation_size=True,
        export_anim_slide_to_zero=True,
        export_skins=True,
        export_all_influences=False,
        export_tangents=False,
        export_cameras=False,
        export_lights=False,
        export_extras=False,
        export_yup=True,
    )
    log(f"wrote {out}: {os.path.getsize(out) / 1e6:.2f} MB")


if __name__ == "__main__":
    main()
