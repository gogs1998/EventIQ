"""
Shared pieces of the figure pipeline. Runs inside Blender's Python (bpy, numpy).

Everything here works on plain numpy arrays pulled out of the mesh, so each
step is explicit: nothing depends on Blender's bake, on a GPU, or on a
modifier being evaluated in a particular order.
"""
import math

import bpy
import numpy as np
from mathutils import Matrix, Vector

LEAF = "_leaf_"


def load_base(path):
    """Imports the base character. Returns (armature, body, eyes)."""
    bpy.ops.wm.read_factory_settings(use_empty=True)
    # Merged, or every uv seam is a crack: smoothing and skin tone both travel over edges.
    bpy.ops.import_scene.gltf(filepath=path, merge_vertices=True)
    for obj in list(bpy.data.objects):
        if obj.name.startswith("Icosphere") or obj.name.startswith("Eyebrows"):
            bpy.data.objects.remove(obj)
    arm = next(o for o in bpy.data.objects if o.type == "ARMATURE")
    body = next(o for o in bpy.data.objects if o.type == "MESH" and "Hero" in o.name)
    eyes = next(o for o in bpy.data.objects if o.type == "MESH" and o.name.startswith("Eyes"))
    return arm, body, eyes


def coords(obj):
    out = np.empty(len(obj.data.vertices) * 3, dtype=np.float64)
    obj.data.vertices.foreach_get("co", out)
    return out.reshape(-1, 3)


def set_coords(obj, co):
    obj.data.vertices.foreach_set("co", np.ascontiguousarray(co, dtype=np.float32).ravel())
    obj.data.update()


def weights(obj, bone_names):
    """Dense (verts, bones) skin weights, rows normalised."""
    index = {name: i for i, name in enumerate(bone_names)}
    group_bone = {g.index: index.get(g.name) for g in obj.vertex_groups}
    out = np.zeros((len(obj.data.vertices), len(bone_names)), dtype=np.float32)
    for v in obj.data.vertices:
        for g in v.groups:
            b = group_bone.get(g.group)
            if b is not None:
                out[v.index, b] = g.weight
    total = out.sum(axis=1, keepdims=True)
    total[total == 0] = 1
    return out / total


def bone_order(arm):
    """Bone names, parents before children."""
    out = []

    def walk(bone):
        out.append(bone.name)
        for child in bone.children:
            walk(child)

    for bone in arm.data.bones:
        if bone.parent is None:
            walk(bone)
    return out


def reshape(arm, meshes, spec, default=(1, 1, 1)):
    """
    Rebuilds the body's proportions. `spec` gives each bone a scale along the
    world axes (the base stands in a T-pose, so an arm's length is x and a
    leg's is z). Each bone carries its vertices by an affine map about its own
    head; a child's head moves with its parent. Blended by skin weight, so a
    narrower chest runs smoothly into an unchanged waist.
    """
    names = bone_order(arm)
    heads = {b.name: np.array(b.head_local) for b in arm.data.bones}
    tails = {b.name: np.array(b.tail_local) for b in arm.data.bones}
    parents = {b.name: (b.parent.name if b.parent else None) for b in arm.data.bones}
    scale = {}
    new_head = {}

    def lookup(name):
        if name in spec:
            return np.array(spec[name], dtype=np.float64)
        stem = name[:-2] if name.endswith(("_l", "_r")) else name
        if stem in spec:
            return np.array(spec[stem], dtype=np.float64)
        return np.array(default, dtype=np.float64)

    for name in names:
        parent = parents[name]
        scale[name] = lookup(name)
        if parent is None:
            new_head[name] = heads[name].copy()
        else:
            new_head[name] = new_head[parent] + scale[parent] * (heads[name] - heads[parent])

    for obj in meshes:
        co = coords(obj)
        w = weights(obj, names)
        out = np.zeros_like(co)
        for i, name in enumerate(names):
            col = w[:, i : i + 1]
            if not col.any():
                continue
            out += col * (new_head[name] + scale[name] * (co - heads[name]))
        set_coords(obj, out)

    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    for name in names:
        eb = arm.data.edit_bones[name]
        roll = eb.roll
        eb.use_connect = False
        eb.head = Vector(new_head[name])
        eb.tail = Vector(new_head[name] + scale[name] * (tails[name] - heads[name]))
        eb.roll = roll
    bpy.ops.object.mode_set(mode="OBJECT")


def scale_all(arm, meshes, factor):
    for obj in meshes:
        set_coords(obj, coords(obj) * factor)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    for eb in arm.data.edit_bones:
        roll = eb.roll
        eb.head = eb.head * factor
        eb.tail = eb.tail * factor
        eb.roll = roll
    bpy.ops.object.mode_set(mode="OBJECT")


def rotate_bone_world(arm, name, axis, degrees):
    """Turns a pose bone about a world axis through its own head."""
    pb = arm.pose.bones[name]
    head = pb.matrix.to_translation()
    turn = Matrix.Translation(head) @ Matrix.Rotation(math.radians(degrees), 4, axis) @ Matrix.Translation(-head)
    pb.matrix = turn @ pb.matrix
    bpy.context.view_layer.update()


def reset_pose(arm):
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)
    bpy.context.view_layer.update()


def photo_pose(arm, pose):
    """The pose the photograph was taken in: stood square, arms hanging."""
    reset_pose(arm)
    for side, sign in (("l", 1), ("r", -1)):
        rotate_bone_world(arm, f"clavicle_{side}", "Y", sign * pose.get("clavicle", 0))
        rotate_bone_world(arm, f"upperarm_{side}", "Y", sign * pose.get("upperarm", 75))
        rotate_bone_world(arm, f"upperarm_{side}", "Z", sign * pose.get("upperarm_forward", 0))
        rotate_bone_world(arm, f"lowerarm_{side}", "Y", sign * pose.get("lowerarm", 5))
        rotate_bone_world(arm, f"lowerarm_{side}", "X", -pose.get("elbow", 0))


def posed(obj):
    """Vertex positions and normals of the mesh as the armature leaves it."""
    deps = bpy.context.evaluated_depsgraph_get()
    deps.update()
    ev = obj.evaluated_get(deps)
    mesh = ev.to_mesh()
    co = np.empty(len(mesh.vertices) * 3, dtype=np.float64)
    mesh.vertices.foreach_get("co", co)
    no = np.empty(len(mesh.vertices) * 3, dtype=np.float64)
    mesh.vertices.foreach_get("normal", no)
    ev.to_mesh_clear()
    return co.reshape(-1, 3), no.reshape(-1, 3)


def triangles(obj):
    """(tris, 3) vertex indices and (tris, 3, 2) uvs of the first uv layer."""
    mesh = obj.data
    mesh.calc_loop_triangles()
    n = len(mesh.loop_triangles)
    tri_v = np.empty(n * 3, dtype=np.int32)
    tri_l = np.empty(n * 3, dtype=np.int32)
    mesh.loop_triangles.foreach_get("vertices", tri_v)
    mesh.loop_triangles.foreach_get("loops", tri_l)
    uv = np.empty(len(mesh.loops) * 2, dtype=np.float64)
    mesh.uv_layers[0].data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    return tri_v.reshape(-1, 3), uv[tri_l.reshape(-1, 3)]


def load_image(path):
    """RGBA float image, row 0 at the TOP."""
    img = bpy.data.images.load(path)
    w, h = img.size
    px = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(px)
    bpy.data.images.remove(img)
    return px.reshape(h, w, 4)[::-1].copy()


def save_image(path, rgba):
    """Writes an RGB(A) float image whose row 0 is the top, values as they are (no colour management)."""
    h, w = rgba.shape[:2]
    if rgba.shape[2] == 3:
        rgba = np.concatenate([rgba, np.ones((h, w, 1), dtype=rgba.dtype)], axis=2)
    img = bpy.data.images.new("out", w, h, alpha=True)
    img.pixels.foreach_set(np.ascontiguousarray(np.clip(rgba[::-1], 0, 1), dtype=np.float32).ravel())
    img.file_format = "PNG"
    img.filepath_raw = path
    img.save()
    bpy.data.images.remove(img)


def polygon_mask(shape, polygon):
    """1 inside the polygon (pixel coordinates, x right, y down), 0 outside."""
    h, w = shape
    gx, gy = np.meshgrid(np.arange(w) + 0.5, np.arange(h) + 0.5)
    inside = np.zeros((h, w), dtype=bool)
    pts = list(polygon)
    for (x0, y0), (x1, y1) in zip(pts, pts[1:] + pts[:1]):
        if y0 == y1:
            continue
        cross = ((y0 <= gy) != (y1 <= gy)) & (gx < (x1 - x0) * (gy - y0) / (y1 - y0) + x0)
        inside ^= cross
    return inside.astype(np.float64)


def inflate(obj, spots):
    """Pushes the surface out (or in) along its normals around a point, like one dab of a sculpting brush. Mirrored in x."""
    co = coords(obj)
    mesh = obj.data
    no = np.empty(len(mesh.vertices) * 3, dtype=np.float64)
    mesh.vertices.foreach_get("normal", no)
    no = no.reshape(-1, 3)
    move = np.zeros_like(co)
    for spot in spots:
        for sign in ((1, -1) if spot.get("mirror", True) and spot["at"][0] != 0 else (1,)):
            centre = np.array(spot["at"], dtype=np.float64) * (sign, 1, 1)
            d = np.linalg.norm((co - centre) / np.array(spot.get("stretch", [1, 1, 1])), axis=1)
            fall = smoothstep(spot["radius"], 0, d)
            direction = no if "push" not in spot else np.array(spot["push"], dtype=np.float64) * (sign, 1, 1)
            move += fall[:, None] * spot["amount"] * direction
    set_coords(obj, co + move)


def warp_head(arm, meshes, pairs, fade=("Head", "neck_01"), depth=True):
    """
    Moves the head's features, seen from the front, onto where the fighter's are:
    `pairs` is [(from x, from z), (to x, to z)] and everything between follows by a
    thin-plate spline. Faded out down the neck by skin weight.
    """
    src = np.array([p[0] for p in pairs], dtype=np.float64)
    dst = np.array([p[1] for p in pairs], dtype=np.float64)
    spline = Warp(src, dst, smooth=1e-6)
    names = bone_order(arm)
    width = (dst[:, 0].max() - dst[:, 0].min()) / (src[:, 0].max() - src[:, 0].min())
    head = np.array(arm.data.bones["Head"].head_local)
    for obj in meshes:
        co = coords(obj)
        w = weights(obj, names)
        amount = w[:, names.index(fade[0])] + 0.5 * w[:, names.index(fade[1])]
        for name in names:
            bone = arm.data.bones[name]
            if bone.parent and bone.parent.name == "Head":
                amount = amount + w[:, names.index(name)]
        amount = np.clip(amount, 0, 1)[:, None]
        xz = spline(co[:, [0, 2]])
        out = co.copy()
        out[:, [0, 2]] = co[:, [0, 2]] * (1 - amount) + xz * amount
        if depth:
            out[:, 1] = co[:, 1] + (co[:, 1] - head[1]) * (width - 1) * amount[:, 0]
        set_coords(obj, out)


def raster(tri_xy, size, attrs=None, depth=None):
    """
    Rasterises triangles into a size x size grid (xy in 0..1, y up).
    Returns (tri index or -1, barycentrics). With `depth` (per-corner values)
    the nearest (smallest) wins; otherwise the last one drawn does.
    """
    owner = np.full((size, size), -1, dtype=np.int32)
    bary = np.zeros((size, size, 3), dtype=np.float32)
    zbuf = np.full((size, size), np.inf, dtype=np.float64) if depth is not None else None
    p = tri_xy * size
    lo = np.floor(p.min(axis=1)).astype(int)
    hi = np.ceil(p.max(axis=1)).astype(int)
    for t in range(len(p)):
        x0, y0 = max(lo[t, 0], 0), max(lo[t, 1], 0)
        x1, y1 = min(hi[t, 0], size - 1), min(hi[t, 1], size - 1)
        if x1 < x0 or y1 < y0:
            continue
        a, b, c = p[t]
        den = (b[1] - c[1]) * (a[0] - c[0]) + (c[0] - b[0]) * (a[1] - c[1])
        if abs(den) < 1e-12:
            continue
        xs = np.arange(x0, x1 + 1) + 0.5
        ys = np.arange(y0, y1 + 1) + 0.5
        gx, gy = np.meshgrid(xs, ys)
        w0 = ((b[1] - c[1]) * (gx - c[0]) + (c[0] - b[0]) * (gy - c[1])) / den
        w1 = ((c[1] - a[1]) * (gx - c[0]) + (a[0] - c[0]) * (gy - c[1])) / den
        w2 = 1 - w0 - w1
        eps = -1e-4
        inside = (w0 >= eps) & (w1 >= eps) & (w2 >= eps)
        if not inside.any():
            continue
        rows = slice(size - 1 - y1, size - y0)
        cols = slice(x0, x1 + 1)
        inside = inside[::-1]
        w0, w1, w2 = w0[::-1], w1[::-1], w2[::-1]
        if zbuf is not None:
            z = w0 * depth[t, 0] + w1 * depth[t, 1] + w2 * depth[t, 2]
            inside &= z < zbuf[rows, cols]
            zbuf[rows, cols][inside] = z[inside]
        owner[rows, cols][inside] = t
        sub = bary[rows, cols]
        sub[inside] = np.stack([w0[inside], w1[inside], w2[inside]], axis=-1)
    return owner, bary, zbuf


def interp(owner, bary, tri_v, values):
    """Per-vertex values carried to every covered texel."""
    covered = owner >= 0
    out = np.zeros(owner.shape + values.shape[1:], dtype=np.float64)
    t = owner[covered]
    b = bary[covered].astype(np.float64)
    corners = values[tri_v[t]]
    out[covered] = (corners * b[..., None]).sum(axis=1) if values.ndim > 1 else (corners * b).sum(axis=1)
    return out


def box_blur(a, radius):
    if radius < 1:
        return a
    k = 2 * radius + 1
    for axis in (0, 1):
        pad = [(0, 0)] * a.ndim
        pad[axis] = (radius + 1, radius)
        c = np.cumsum(np.pad(a, pad, mode="edge"), axis=axis, dtype=np.float64)
        n = a.shape[axis]
        upper = np.take(c, np.arange(k, k + n), axis=axis)
        lower = np.take(c, np.arange(0, n), axis=axis)
        a = (upper - lower) / k
    return a


def blur(a, radius):
    """Three box blurs: near enough a gaussian of about that radius."""
    r = max(1, int(round(radius / 1.7)))
    for _ in range(3):
        a = box_blur(a, r)
    return a


def sample(image, u, v):
    """Bilinear sample; u right, v DOWN, both in pixels."""
    h, w = image.shape[:2]
    u = np.clip(u, 0, w - 1.001)
    v = np.clip(v, 0, h - 1.001)
    x0 = np.floor(u).astype(int)
    y0 = np.floor(v).astype(int)
    fx = (u - x0)[..., None]
    fy = (v - y0)[..., None]
    a = image[y0, x0]
    b = image[y0, x0 + 1]
    c = image[y0 + 1, x0]
    d = image[y0 + 1, x0 + 1]
    return (a * (1 - fx) + b * fx) * (1 - fy) + (c * (1 - fx) + d * fx) * fy


class Warp:
    """Thin-plate spline from one set of 2D points onto another."""

    def __init__(self, src, dst, smooth=0.0):
        src = np.asarray(src, dtype=np.float64)
        dst = np.asarray(dst, dtype=np.float64)
        n = len(src)
        self.src = src
        k = self._kernel(src, src) + smooth * np.eye(n)
        p = np.hstack([np.ones((n, 1)), src])
        a = np.zeros((n + 3, n + 3))
        a[:n, :n] = k
        a[:n, n:] = p
        a[n:, :n] = p.T
        b = np.zeros((n + 3, 2))
        b[:n] = dst
        self.coef = np.linalg.solve(a, b)

    @staticmethod
    def _kernel(a, b):
        d2 = ((a[:, None, :] - b[None, :, :]) ** 2).sum(axis=2)
        return np.where(d2 > 0, d2 * np.log(d2 + 1e-300), 0.0) * 0.5

    def __call__(self, pts):
        pts = np.asarray(pts, dtype=np.float64)
        out = np.empty_like(pts)
        n = len(self.src)
        for start in range(0, len(pts), 200000):
            chunk = pts[start : start + 200000]
            k = self._kernel(chunk, self.src)
            out[start : start + 200000] = k @ self.coef[:n] + self.coef[n] + chunk @ self.coef[n + 1 :]
        return out


def smoothstep(lo, hi, x):
    t = np.clip((x - lo) / (hi - lo), 0, 1)
    return t * t * (3 - 2 * t)


def cycles(scene, samples=24):
    scene.render.engine = "CYCLES"
    scene.cycles.device = "CPU"
    scene.cycles.samples = samples
    scene.cycles.use_denoising = False
    scene.render.threads_mode = "FIXED"
    scene.render.threads = 3
    scene.cycles.max_bounces = 3


def rest_in_a_pose(arm, meshes, body, degrees, smooth=0.6, iterations=30):
    """
    Makes arms-lowered the rest pose. The base is modelled in a T-pose, and a
    fighter spends the whole face-off with the arms down or in a guard: skinned
    from a T, the shoulders fold in on themselves. Lowered once here with a
    corrective smooth over the fold, the shoulder is then modelled where it is used.
    """
    reset_pose(arm)
    for side, sign in (("l", 1), ("r", -1)):
        rotate_bone_world(arm, f"clavicle_{side}", "Y", sign * degrees * 0.12)
        rotate_bone_world(arm, f"upperarm_{side}", "Y", sign * degrees * 0.88)
    mod = body.modifiers.new("fix", "CORRECTIVE_SMOOTH")
    mod.factor = smooth
    mod.iterations = iterations
    mod.rest_source = "ORCO"
    mod.use_only_smooth = False
    mod.use_pin_boundary = True
    shaped = {obj.name: posed(obj)[0] for obj in meshes}
    body.modifiers.remove(mod)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="POSE")
    bpy.ops.pose.armature_apply(selected=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    for obj in meshes:
        set_coords(obj, shaped[obj.name])
    reset_pose(arm)


def strip_leaves(arm, obj):
    """Drops the end-of-chain bones that carry no skin: twelve fewer for the phone to move."""
    names = [b.name for b in arm.data.bones if LEAF in b.name or b.name.endswith(("_leaf_l", "_leaf_r"))]
    for name in names:
        group = obj.vertex_groups.get(name)
        parent = arm.data.bones[name].parent.name
        if group is not None:
            target = obj.vertex_groups[parent]
            for v in obj.data.vertices:
                for g in v.groups:
                    if g.group == group.index and g.weight > 0:
                        target.add([v.index], g.weight, "ADD")
            obj.vertex_groups.remove(group)
    bpy.context.view_layer.objects.active = arm
    bpy.ops.object.mode_set(mode="EDIT")
    for name in names:
        arm.data.edit_bones.remove(arm.data.edit_bones[name])
    bpy.ops.object.mode_set(mode="OBJECT")
    return len(arm.data.bones)
