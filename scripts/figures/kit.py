"""
What a fighter wears: shorts, gloves, and hair where there is any. Runs inside Blender's Python.

Shorts and gloves are shells lifted off the body's own surface, carrying the
same skin weights, so they move exactly as the body under them moves; the skin
they cover is removed, so nothing can poke through in motion.
"""
import math

import bmesh
import bpy
import numpy as np

import figlib as F

# The kit's one small picture, as (u0, v0, u1, v1) with v up.
SHORTS = (0.0, 0.5, 1.0, 1.0)
GLOVES = (0.0, 0.0, 0.5, 0.5)
HAIR = (0.5, 0.0, 1.0, 0.5)

CORNERS = {"red": (0.78, 0.06, 0.05), "blue": (0.06, 0.19, 0.76)}


def into(region, u, v):
    u = min(max(u, 0.03), 0.97)
    v = min(max(v, 0.03), 0.97)
    return (region[0] + (region[2] - region[0]) * u, region[1] + (region[3] - region[1]) * v)


def vertex_normals(obj):
    no = np.empty(len(obj.data.vertices) * 3, dtype=np.float64)
    obj.data.vertices.foreach_get("normal", no)
    return no.reshape(-1, 3)


def shell(body, name, chosen, offset, uv_of, snap=None):
    """
    Lifts the chosen faces off the body into an object of their own. `chosen` is a
    per-vertex bool; a face comes along when all its corners are chosen. `offset`
    is how far each vertex stands off the skin. Every open edge is turned back in
    to just under the skin, so a hem has thickness and no hollow shows.
    Returns (object, indices of the body vertices it covers).
    """
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    deform = bm.verts.layers.deform.verify()
    keep = [f for f in bm.faces if all(chosen[v.index] for v in f.verts)]
    covered = {v.index for f in keep for v in f.verts}

    out = bmesh.new()
    out_deform = out.verts.layers.deform.verify()
    uv_layer = out.loops.layers.uv.new("UVMap")

    def copy_of(index, lifted):
        source = bm.verts[index]
        stand = offset[index] if lifted else -0.003
        v = out.verts.new(source.co + source.normal * stand)
        for group, weight in source[deform].items():
            v[out_deform][group] = weight
        return v

    outer = {index: copy_of(index, True) for index in covered}
    source_of = {v: index for index, v in outer.items()}
    for face in keep:
        new = out.faces.new([outer[v.index] for v in face.verts])
        new.smooth = True
        for loop in new.loops:
            loop[uv_layer].uv = uv_of(source_of[loop.vert], 1.0)

    inner = {}
    open_edges = [e for e in out.edges if len(e.link_faces) == 1]
    if snap:
        # A hem cut along whatever faces happened to fall inside is ragged; level it.
        for v in {v for e in open_edges for v in e.verts}:
            snap(v.co)
    for edge in open_edges:
        loops = list(edge.link_faces[0].loops)
        a = next(l.vert for i, l in enumerate(loops) if l.vert in edge.verts and loops[(i + 1) % len(loops)].vert in edge.verts)
        b = edge.other_vert(a)
        for v in (a, b):
            if v not in inner:
                inner[v] = copy_of(source_of[v], False)
                if snap:
                    snap(inner[v].co)
        rim = out.faces.new([b, a, inner[a], inner[b]])
        rim.smooth = True
        for loop in rim.loops:
            if loop.vert in source_of:
                loop[uv_layer].uv = uv_of(source_of[loop.vert], 1.0)
            else:
                source = next(source_of[o] for o, i in inner.items() if i is loop.vert)
                loop[uv_layer].uv = uv_of(source, 0.0)

    mesh = bpy.data.meshes.new(name)
    out.normal_update()
    out.to_mesh(mesh)
    out.free()
    bm.free()
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    for group in body.vertex_groups:
        obj.vertex_groups.new(name=group.name)
    obj.parent = body.parent
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = body.parent
    return obj, covered


def uncover(body, covered_sets, margin=2):
    """Removes the skin a shell hides, keeping a couple of rings in under its edge."""
    bm = bmesh.new()
    bm.from_mesh(body.data)
    bm.verts.ensure_lookup_table()
    doomed = set()
    for covered in covered_sets:
        inside = set(covered)
        for _ in range(margin):
            edge = {i for i in inside if any(e.other_vert(bm.verts[i]).index not in inside for e in bm.verts[i].link_edges)}
            inside -= edge
        doomed |= inside
    bmesh.ops.delete(bm, geom=[bm.verts[i] for i in doomed], context="VERTS")
    bm.to_mesh(body.data)
    bm.free()
    body.data.update()


def make_shorts(cfg, arm, body):
    names = F.bone_order(arm)
    w = F.weights(body, names)
    co = F.coords(body)
    k = cfg["height"] / 1.85
    spec = cfg.get("shorts", {})
    top = spec.get("top", 1.085) * k
    hem = spec.get("hem", 0.70) * k
    lower = sum(w[:, names.index(n)] for n in ("pelvis", "thigh_l", "thigh_r", "spine_01", "spine_02"))
    chosen = (lower > 0.5) & (co[:, 2] < top) & (co[:, 2] > hem)
    # Loose in the leg, snug at the waist: a board short, not a second skin.
    down = F.smoothstep(top - 0.12 * k, hem, co[:, 2])
    offset = 0.007 + 0.02 * down
    pelvis = np.array(arm.data.bones["pelvis"].head_local)

    def uv_of(index, lifted):
        x, y, z = co[index]
        around = abs(math.atan2(x, -(y - pelvis[1]))) / math.pi
        height = (z - hem) / (top - hem)
        return into(SHORTS, around, height if lifted else height - 0.02)

    def snap(position):
        position.z = top if position.z > (top + hem) / 2 else hem

    return shell(body, "Shorts", chosen, offset, uv_of, snap)


def make_gloves(cfg, arm, body, closed=False):
    names = F.bone_order(arm)
    w = F.weights(body, names)
    co = F.coords(body)
    no = vertex_normals(body)
    k = cfg["height"] / 1.85
    chosen = np.zeros(len(co), dtype=bool)
    offset = np.zeros(len(co))
    along = np.zeros(len(co))
    for side in ("l", "r"):
        bones = arm.data.bones
        wrist = np.array(bones[f"hand_{side}"].head_local)
        knuckle = np.array(bones[f"middle_01_{side}"].head_local)
        tip = np.array(bones[f"middle_02_{side}"].head_local)
        across = np.array(bones[f"pinky_01_{side}"].head_local) - np.array(bones[f"index_01_{side}"].head_local)
        forward = (knuckle - wrist) / np.linalg.norm(knuckle - wrist)
        dorsal = np.cross(forward, across)
        dorsal /= np.linalg.norm(dorsal)
        if dorsal[2] < 0:
            dorsal = -dorsal
        hand = w[:, names.index(f"hand_{side}")]
        first = sum(w[:, names.index(f"{f}_01_{side}")] for f in ("index", "middle", "ring", "pinky", "thumb"))
        fore = w[:, names.index(f"lowerarm_{side}")]
        reach = (co - wrist) @ forward
        cuff = (fore > 0.2) & (reach > -0.055 * k) & (np.linalg.norm(co - wrist, axis=1) < 0.12 * k)
        # Open-fingered: the pad stops at the middle of the first knuckle.
        limit = (tip - wrist) @ forward - 0.012 * k
        if closed:
            # A generated hand is a mitten with no fingers to leave out: the pad covers all of it, or its open end shows the inside.
            limit = float(reach[hand + first > 0.5].max()) + 0.005 if (hand + first > 0.5).any() else limit
        mine = ((hand + first > 0.5) & (reach < limit)) | cuff
        chosen |= mine
        back = np.clip(no @ dorsal, 0, 1)
        over_knuckles = F.smoothstep(0.02 * k, 0.07 * k, reach) * F.smoothstep(limit + 0.02 * k, limit - 0.03 * k, reach)
        offset = np.where(mine, 0.005 + 0.016 * back * over_knuckles, offset)
        along = np.where(mine, (reach + 0.055 * k) / (limit + 0.055 * k), along)

    def uv_of(index, lifted):
        return into(GLOVES, along[index], 0.5 + 0.4 * (offset[index] - 0.005) / 0.016 if lifted else 0.1)

    return shell(body, "Gloves", chosen, offset, uv_of)


def make_twists(cfg, arm, body):
    """
    Short twists over the crown: real geometry, one tapered, bent little rope per
    twist, rooted on the scalp above the hairline and thrown back and outwards.
    """
    spec = cfg["twists"]
    scalp = cfg["scalp"]
    rng = np.random.default_rng(spec.get("seed", 5))
    names = F.bone_order(arm)
    head_w = F.weights(body, names)[:, names.index("Head")]
    co = F.coords(body)
    no = vertex_normals(body)
    line = scalp["front_z"] - scalp["slope"] * (co[:, 1] - scalp["front_y"])
    crown = (head_w > 0.9) & (co[:, 2] > line + spec.get("above", 0.02))
    candidates = np.flatnonzero(crown)
    rng.shuffle(candidates)
    spacing = spec.get("spacing", 0.017)
    roots = []
    for index in candidates:
        if all(np.linalg.norm(co[index] - co[r]) > spacing for r in roots):
            roots.append(index)
    centre = co[crown].mean(axis=0)
    bm = bmesh.new()
    uv_layer = bm.loops.layers.uv.new("UVMap")
    sides, rings = 5, 4
    for n, root in enumerate(roots):
        origin = co[root] - no[root] * 0.004
        outward = co[root] - centre
        outward[2] = 0
        length = spec.get("length", 0.04) * rng.uniform(0.75, 1.25)
        radius = spec.get("radius", 0.0065) * rng.uniform(0.85, 1.15)
        lean = no[root] * 0.55 + np.array([0, 0.55, 0]) + outward * 1.2 + rng.normal(0, 0.12, 3)
        lean /= np.linalg.norm(lean)
        droop = np.array([0, 0.3, -0.9]) + outward * 2.0
        twist = rng.uniform(0, math.tau)
        previous = None
        u0 = rng.uniform(0, 0.8)
        for ring in range(rings + 1):
            t = ring / rings
            centre_line = origin + lean * length * t + droop * length * 0.35 * t * t
            tangent = lean + droop * 0.7 * t
            tangent /= np.linalg.norm(tangent)
            side = np.cross(tangent, [0.3, 0.2, 0.9])
            side /= np.linalg.norm(side)
            up = np.cross(tangent, side)
            r = radius * (1.0 - 0.3 * t * t * t) * (1 + 0.14 * math.sin(t * 11 + twist))
            loop = []
            for s in range(sides):
                a = twist + t * 2.4 + s * math.tau / sides
                loop.append(bm.verts.new(centre_line + (side * math.cos(a) + up * math.sin(a)) * r))
            if previous:
                for s in range(sides):
                    face = bm.faces.new([previous[s], previous[(s + 1) % sides], loop[(s + 1) % sides], loop[s]])
                    face.smooth = True
                    us = [s / sides, (s + 1) / sides, (s + 1) / sides, s / sides]
                    vs = [(ring - 1) / rings, (ring - 1) / rings, t, t]
                    for l, uu, vv in zip(face.loops, us, vs):
                        l[uv_layer].uv = into(HAIR, (u0 + uu * 0.2) % 1.0, vv)
            previous = loop
        tip = bm.verts.new(origin + lean * length * 1.1 + droop * length * 0.45)
        for s in range(sides):
            face = bm.faces.new([previous[s], previous[(s + 1) % sides], tip])
            face.smooth = True
            for l in face.loops:
                l[uv_layer].uv = into(HAIR, u0, 0.98)
    mesh = bpy.data.meshes.new("Hair")
    bm.normal_update()
    bm.to_mesh(mesh)
    bm.free()
    obj = bpy.data.objects.new("Hair", mesh)
    bpy.context.scene.collection.objects.link(obj)
    for group in body.vertex_groups:
        obj.vertex_groups.new(name=group.name)
    obj.vertex_groups["Head"].add(list(range(len(mesh.vertices))), 1.0, "REPLACE")
    obj.parent = arm
    mod = obj.modifiers.new("Armature", "ARMATURE")
    mod.object = arm
    return obj, len(roots)


def kit_picture(cfg, size=512):
    """Shorts, gloves and hair in one small picture. Black shorts, trim and gloves in the corner colour."""
    rng = np.random.default_rng(11)
    corner = np.array(CORNERS[cfg["corner"]])
    img = np.zeros((size, size, 3))
    weave = F.blur(rng.standard_normal((size, size)), 1.0)
    weave /= weave.std()
    ys, xs = np.mgrid[0:size, 0:size]
    u = (xs + 0.5) / size
    v = 1 - (ys + 0.5) / size

    # Shorts: v in 0.5..1 (hem to waistband), u from the front seam round to the back.
    sv = (v - 0.5) / 0.5
    black = np.array([0.035, 0.035, 0.04])
    shorts = np.broadcast_to(black, (size, size, 3)).copy()
    band = F.smoothstep(0.89, 0.91, sv)
    stripe = F.smoothstep(0.43, 0.45, u) * F.smoothstep(0.57, 0.55, u) * (1 - band)
    hem = F.smoothstep(0.075, 0.06, sv)
    pipe = F.smoothstep(0.875, 0.885, sv) * F.smoothstep(0.895, 0.885, sv)
    trim = np.clip(band + stripe + hem, 0, 1)[..., None]
    shorts = shorts * (1 - trim) + corner * trim
    shorts = shorts * (1 - pipe[..., None]) + np.array([0.85, 0.85, 0.85]) * pipe[..., None]
    shorts *= (1 + 0.10 * weave)[..., None]
    # A fold of shadow under the waistband and down the leg, or it reads as paint.
    shorts *= (0.82 + 0.18 * np.sin(u * 37 + np.sin(sv * 9) * 2) ** 2 * (1 - band))[..., None] * 0.5 + 0.5
    img[v >= 0.5] = shorts[v >= 0.5]

    # Gloves: u in 0..0.5 from cuff to knuckle, v in 0..0.5 from palm side up to the top of the pad.
    gu = u / 0.5
    gv = v / 0.5
    glove = np.broadcast_to(corner, (size, size, 3)).copy()
    cuff = F.smoothstep(0.24, 0.22, gu)[..., None]
    glove = glove * (1 - cuff) + black * 1.4 * cuff
    strap = (F.smoothstep(0.10, 0.12, gu) * F.smoothstep(0.18, 0.16, gu))[..., None]
    glove = glove * (1 - strap) + np.array([0.8, 0.8, 0.8]) * strap * 0.9
    glove *= (0.75 + 0.25 * F.smoothstep(0.2, 0.9, gv))[..., None]
    glove *= (1 + 0.05 * weave)[..., None]
    pick = (v < 0.5) & (u < 0.5)
    img[pick] = glove[pick]

    # Hair: near black with a brown cast, ribbed along the twist.
    hu = (u - 0.5) / 0.5
    hv = v / 0.5
    strand = 0.5 + 0.5 * np.sin(hu * 60 + hv * 25)
    hair = np.array(cfg.get("twists", {}).get("colour", [0.05, 0.04, 0.035]))[None, None, :] * (0.55 + 0.9 * strand[..., None])
    hair = hair * (1 + 0.25 * weave)[..., None]
    pick = (v < 0.5) & (u >= 0.5)
    img[pick] = hair[pick]
    return np.clip(img, 0, 1)
