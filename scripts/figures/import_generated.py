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
  2. decimates it to the triangle budget (25k, the same order as the hand-built figures);
  3. lowers the base body's arms to the generated figure's arm angle, then bends the
     base body and its skeleton onto the generated figure's front silhouette with a
     thin-plate spline through about thirty matched silhouette points (crotch, knees,
     ankles, feet, hips, waist, armpits, shoulders, neck, head, hands);
  4. copies the skin weights from the bent base body to the generated mesh (nearest
     surface, interpolated), at most four bones per vertex, fingers folded into the hand
     (a generated hand is a mitten, and curling fingers through it tears it);
  5. optionally adds the corner-coloured gloves as shells, exactly as the hand-built
     figures have them (kit.py), and shorts only if asked (the generated figure already
     wears black shorts in its texture);
  6. bakes the same written clips (motion.py: Idle, StepIn, Stare, StepBack) and exports
     public/face-off/figures/<id>.glb with the same exporter settings as build_figure.py,
     so lib/figures.ts and components/face-off/figure.ts load it unchanged.

What will need tuning once real outputs arrive (written before any existed):
  - FACING. The notebook guesses the front by matching renders to the input picture.
    Check previews/<id>-front-check.png; if the figure comes in backwards or sideways,
    pass --front-yaw <degrees> (the yaw in TRELLIS's z-up frame that faces the camera;
    the meta file's front_yaw_deg is the default).
  - THE SILHOUETTE FIT (silhouette_features). Thresholds are fractions of height chosen
    for a standing A-pose. Arms that touch the hips, legs pressed together, or a wide
    stance will move or drop features. Run with --stage fit first and look at
    <work>/<id>-fit-before.png and -fit-after.png (base red, generated green, matched
    points white); every dropped feature is logged.
  - HAIR. Height is measured to the top of the mesh. Twists standing proud of the scalp
    make the body slightly short: --hair 0.03 allows 3cm of it.
  - WEIGHTS at the armpits and between the thighs, where nearest-surface transfer can
    take the wrong limb's weight. Look at the Stare renders; widening --arms helps.
  - MATERIAL. TRELLIS writes no metallic factor, which glTF reads as fully metallic;
    this script sets metallic 0 and roughness 0.55, like the skin of the hand-built ones.
  - The texture's lighting is the photograph's and the generator's, baked in. The
    browser's arena light goes over the top of it, as it does for the hand-built figures.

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


def dress(cfg, args, arm, gen, log):
    parts = []
    covered = []
    if args.shorts:
        shorts, under = K.make_shorts(cfg, arm, gen)
        parts.append(shorts)
        covered.append(under)
    if args.gloves:
        gloves, under = K.make_gloves(cfg, arm, gen)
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
    decimate(gen, budget, log)

    # Fit the base to the generated figure: arms first, then the silhouette.
    sil_gen = Silhouette(gen, h)
    f_gen = silhouette_features(sil_gen, log, "generated")
    degrees = args.arms if args.arms is not None else (arm_angle(f_gen) or 70.0)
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
    bpy.data.objects.remove(body)
    fix_material(gen)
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
