"""
Puts the fighter's own photograph back on a generated figure's face and chest, and
evens out the skin the generator guessed at. Runs inside Blender's Python.

TRELLIS rebuilds the picture it was given at its own resolution: the body comes out
well, the face comes out soft and the eyes smudged, and the back (which it never saw)
can come out a different colour from the front. The photograph is still there, at
full resolution, and it is the same picture the model was made from, so it lines up
with the front of the figure. This bakes it into the figure's own texture atlas:

  - every texel of the atlas is given the point on the mesh it paints (position and
    normal), by rasterising the mesh in UV space;
  - the photograph is fitted to the mesh's front silhouette (scale and offset, then the
    head again on its own, so a fraction of a centimetre of error does not put the eyes
    on the brow), and each front-facing, unoccluded texel above the waistband takes the
    photograph's colour, faded by how squarely it faces the camera and by how solid the
    photograph's cut-out is there, so there is no edge at the hairline, jaw or sides;
  - skin the camera never saw is pulled towards the tone of the same limb's front, only
    where it strays (a whitened back of an arm, a grey web), keeping its fine detail;
  - anything bright on the back of the shorts (a logo mirrored through from the front)
    is painted out in the shorts' own colour.

The low-frequency colour each fix works against is taken over the mesh surface, not
in the atlas, whose charts sit next to unrelated parts of the body.
"""
import numpy as np

import figlib as F
import texture as T

LUMA = np.array([0.299, 0.587, 0.114])


def vertex_normals(obj):
    no = np.empty(len(obj.data.vertices) * 3, dtype=np.float64)
    obj.data.vertices.foreach_get("normal", no)
    return no.reshape(-1, 3)


def edges_of(obj):
    e = np.empty(len(obj.data.edges) * 2, dtype=np.int32)
    obj.data.edges.foreach_get("vertices", e)
    return e.reshape(-1, 2)


def smooth_over_surface(values, edges, rounds):
    """Each vertex takes its neighbours' mean, `rounds` times: a blur that follows the skin, not the atlas."""
    n = len(values)
    a, b = edges[:, 0], edges[:, 1]
    degree = np.ones(n)
    np.add.at(degree, a, 1)
    np.add.at(degree, b, 1)
    out = values.copy()
    for _ in range(rounds):
        total = out.copy()
        np.add.at(total, a, out[b])
        np.add.at(total, b, out[a])
        out = total / degree[:, None]
    return out


def vertex_colours(obj, image):
    """The texture's colour at each vertex, averaged over the vertex's corners (a vertex on a seam has several)."""
    mesh = obj.data
    n = len(mesh.vertices)
    lv = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", lv)
    uv = np.empty(len(mesh.loops) * 2)
    mesh.uv_layers[0].data.foreach_get("uv", uv)
    uv = uv.reshape(-1, 2)
    h, w = image.shape[:2]
    c = F.sample(image[..., :3], uv[:, 0] * w - 0.5, (1 - uv[:, 1]) * h - 0.5)
    total = np.zeros((n, 3))
    count = np.zeros(n)
    np.add.at(total, lv, c)
    np.add.at(count, lv, 1)
    return total / np.maximum(count, 1)[:, None]


class Atlas:
    """Which point of the mesh each texel paints."""

    def __init__(self, obj, size):
        self.tri_v, uv = F.triangles(obj)
        self.owner, self.bary, _ = F.raster(uv, size)
        self.covered = self.owner >= 0
        self.size = size

    def carry(self, values):
        return F.interp(self.owner, self.bary, self.tri_v, values)


class Front:
    """The mesh seen from the front: a depth picture (nearest y) over x and z, in metres."""

    def __init__(self, co, tri_v, height, res=1200):
        self.origin = np.array([-0.62 * height, -0.03 * height])
        self.extent = 1.24 * height
        self.res = res
        tri = (co[tri_v][:, :, [0, 2]] - self.origin) / self.extent
        owner, _, self.zbuf = F.raster(tri, res, depth=co[tri_v][:, :, 1])
        self.mask = owner >= 0

    def cell(self, xz):
        g = (xz - self.origin) / self.extent * self.res
        col = np.clip(g[:, 0].astype(int), 0, self.res - 1)
        row = np.clip(self.res - 1 - g[:, 1].astype(int), 0, self.res - 1)
        return row, col

    def points(self):
        """Metres at every covered cell, and which cells they are."""
        rows, cols = np.nonzero(self.mask)
        x = self.origin[0] + (cols + 0.5) / self.res * self.extent
        z = self.origin[1] + (self.res - 1 - rows + 0.5) / self.res * self.extent
        return np.stack([x, z], axis=1)

    def visible(self, position, slack=0.012):
        row, col = self.cell(position[:, [0, 2]])
        return position[:, 1] <= self.zbuf[row, col] + slack


def to_photo(t, xz):
    """(scale px per metre, u offset, v offset): u = s x + bu, v = -s z + bv (row 0 at the top)."""
    s, bu, bv = t
    return np.stack([s * xz[:, 0] + bu, -s * xz[:, 1] + bv], axis=1)


def fit_photo(front, alpha, region, log, label, start=None, span=(0.04, 12)):
    """Scale and offset taking the mesh's front silhouette onto the photograph's cut-out, best overlap within `region` (a bool over mesh cells, z test)."""
    solid = (alpha > 0.5).astype(np.float64)
    h, w = alpha.shape
    rows, cols = np.nonzero(solid > 0)
    pts_all = front.points()
    if start is None:
        zmin, zmax = pts_all[:, 1].min(), pts_all[:, 1].max()
        s = (rows.max() - rows.min()) / (zmax - zmin)
        bv = rows.min() + s * zmax
        chest = (pts_all[:, 1] > 0.6 * zmax) & (pts_all[:, 1] < 0.7 * zmax)
        prow = (rows > bv - s * 0.7 * zmax) & (rows < bv - s * 0.6 * zmax)
        bu = np.median(cols[prow]) - s * np.median(pts_all[chest, 0])
        start = (s, bu, bv)
    # Score over a box round the region: inside the mesh and inside the cut-out both count.
    lo, hi = pts_all[region].min(axis=0) - 0.04, pts_all[region].max(axis=0) + 0.04
    g = front.res
    xs = front.origin[0] + (np.arange(g) + 0.5) / g * front.extent
    zs = front.origin[1] + (g - 1 - np.arange(g) + 0.5) / g * front.extent
    keep_c = (xs > lo[0]) & (xs < hi[0])
    keep_r = (zs > lo[1]) & (zs < hi[1])
    gx, gz = np.meshgrid(xs[keep_c], zs[keep_r])
    m = front.mask[np.ix_(keep_r, keep_c)].ravel()
    xz = np.stack([gx.ravel(), gz.ravel()], axis=1)
    step = max(1, len(xz) // 60000)
    xz, m = xz[::step], m[::step]

    def score(t):
        uv = to_photo(t, xz)
        a = F.sample(solid[..., None], uv[:, 0], uv[:, 1])[:, 0] > 0.5
        return (a & m).sum() / max((a | m).sum(), 1)

    best, best_t = score(start), start
    frac, px = span
    for rnd in range(3):
        s0, u0, v0 = best_t
        for ds in np.linspace(-frac, frac, 7):
            for du in np.linspace(-px, px, 7):
                for dv in np.linspace(-px, px, 7):
                    t = (s0 * (1 + ds), u0 + du, v0 + dv)
                    sc = score(t)
                    if sc > best:
                        best, best_t = sc, t
        frac, px = frac / 3, px / 3
    log(f"photograph fitted to the {label}: {best_t[0]:.0f} px/m, overlap {best:.3f}")
    return best_t


def project_photo(texture, atlas, P, N, front, photo, f, h, log, strength=1.0):
    """Blends the photograph into the texture where the front camera sees the figure squarely, above the waistband."""
    alpha = photo[..., 3]
    pts = front.points()
    body_t = fit_photo(front, alpha, pts[:, 1] > 0.45 * h, log, "body")
    neck_z = f.get("neck_n", (0, 0.86 * h))[1]
    head_t = fit_photo(front, alpha, pts[:, 1] > neck_z - 0.02 * h, log, "head", start=body_t, span=(0.05, 14))

    cov = atlas.covered
    pos, nor = P[cov], N[cov]
    xz = pos[:, [0, 2]]
    # The head's fit above the neck, the body's below, crossing over the neck.
    k = F.smoothstep(neck_z - 0.03 * h, neck_z + 0.01 * h, xz[:, 1])[:, None]
    uv = to_photo(body_t, xz) * (1 - k) + to_photo(head_t, xz) * k
    # Trust the cut-out only well inside its edge: its rim is half background, and a millimetre of misfit at the skull's edge paints the studio wall on a cheek.
    trust = F.smoothstep(0.75, 0.99, F.blur(alpha, 12) * (alpha > 0.9))
    colour = F.sample(photo[..., :3], uv[:, 0], uv[:, 1])
    t = F.sample(trust[..., None], uv[:, 0], uv[:, 1])[:, 0]
    # On the head the photograph is trusted further round: the generated nose and cheekbones are not quite where the
    # photograph's are, and a face that falls back to the generator's grey down the side of the nose reads as a mask.
    facing = F.smoothstep(0.2, 0.62, -nor[:, 1]) * (1 - k[:, 0]) + F.smoothstep(0.02, 0.4, -nor[:, 1]) * k[:, 0]
    seen = front.visible(pos).astype(np.float64)
    # The photograph is the real one above the waistband; below it, the legs were painted for the generator.
    band = f.get("waist_n", (0, 0.6 * h))[1] - 0.02 * h
    above = F.smoothstep(band, band + 0.05 * h, xz[:, 1])
    w = np.clip(t * facing * seen * above * strength, 0, 1)

    old = texture[cov][:, :3]
    sure = w > 0.6
    if sure.sum() > 100:
        gain = np.median(old[sure], axis=0) / np.maximum(np.median(colour[sure], axis=0), 1e-3)
        log(f"photograph against the generated texture, per channel: {np.round(gain, 3).tolist()}")
        # The photograph's own colour is the real one; only a gross cast is corrected, and only halfway.
        colour = colour * np.clip(gain, 0.85, 1.15)[None, :] ** 0.5
    out = texture.copy()
    out[cov, :3] = old * (1 - w[:, None]) + colour * w[:, None]
    log(f"photograph painted onto {int((w > 0.5).sum())} texels ({int((w > 0.05).sum())} touched)")
    weight = np.zeros(atlas.covered.shape)
    weight[cov] = w
    return out, weight


def even_skin(texture, atlas, obj, P, N, W, names, shorts_v, f, h, log, legs=0.5, arms=0.5, reference=None):
    """
    Pulls skin the camera never saw towards the tone of the same part's front, where
    it strays. Works on the slow colour over the surface; the fine detail stays. The
    front's tone is read from `reference` (the texture with the photograph on it), so
    the back is matched to the photograph and not to the generator's darker guess at it.
    """
    co = F.coords(obj)
    edges = edges_of(obj)
    vc = vertex_colours(obj, texture)
    slow = smooth_over_surface(vc, edges, 12)
    ref_slow = slow if reference is None else smooth_over_surface(vertex_colours(obj, reference), edges, 12)
    nv = vertex_normals(obj)
    neck_z = f.get("neck_n", (0, 0.86 * h))[1]

    def part(prefixes):
        return sum(W[:, names.index(n)] for n in names if n.startswith(prefixes))

    regions = {
        "left arm": part(("upperarm_l", "lowerarm_l", "hand_l")),
        "right arm": part(("upperarm_r", "lowerarm_r", "hand_r")),
        "torso": part(("spine", "pelvis", "clavicle")),
        "legs": part(("thigh", "calf", "foot", "ball")),
    }
    skin = (~shorts_v) & (co[:, 2] < neck_z - 0.01 * h)
    front = nv[:, 1] < -0.45
    target = np.zeros_like(slow)
    pull = np.zeros(len(co))
    torso_tone = None
    for name, r in regions.items():
        mine = skin & (r > 0.6)
        ref = mine & front
        if ref.sum() < 20:
            continue
        tone = np.median(ref_slow[ref], axis=0)
        if name == "torso":
            torso_tone = tone
        target[r > 0.5] = tone
        lum, ref_lum = slow @ LUMA, tone @ LUMA
        sat = slow.max(axis=1) - slow.min(axis=1)
        ref_sat = tone.max() - tone.min()
        # How far off: much brighter or darker than the front, or greyer (a web the generator filled with background).
        off = np.maximum(F.smoothstep(0.08, 0.35, np.abs(np.log(np.maximum(lum, 1e-3) / ref_lum))), F.smoothstep(0.2, 0.6, 1 - sat / max(ref_sat, 1e-3)))
        p = np.where(mine, off, 0.0)
        pull = np.maximum(pull, p * (r > 0.5))
        log(f"{name}: front tone {np.round(tone, 3).tolist()}, {int((p > 0.5).sum())} vertices pulled")
    if torso_tone is not None:
        # The legs were painted for the generator, and an arm in the photograph's shadow comes out
        # darker than the other: each is met part of the way by the chest's tone.
        for name, amount in (("legs", legs), ("left arm", arms), ("right arm", arms)):
            if amount <= 0:
                continue
            mine = skin & (regions[name] > 0.5)
            target[mine] = target[mine] * (1 - amount) + torso_tone * amount
            pull = np.where(mine, np.maximum(pull, amount * 0.8), pull)
    pull = smooth_over_surface(pull[:, None], edges, 4)[:, 0]
    # Per texel: the slow colour moved to the target, the fine detail kept, scaled with the brightness change.
    slow_t = atlas.carry(slow)
    target_t = atlas.carry(target)
    pull_t = atlas.carry(pull[:, None])[..., 0]
    cov = atlas.covered & (pull_t > 0.01)
    out = texture.copy()
    s_old = slow_t[cov]
    s_new = s_old * (1 - pull_t[cov, None]) + target_t[cov] * pull_t[cov, None]
    ratio = np.clip((s_new @ LUMA) / np.maximum(s_old @ LUMA, 1e-3), 0.4, 1.6)[:, None]
    detail = texture[cov][:, :3] - s_old
    out[cov, :3] = np.clip(s_new + detail * ratio, 0, 1)
    return out


def clean_shorts(texture, atlas, obj, P, N, shorts_v, log, darken=0.7):
    """Paints out anything bright on the back of the shorts: a logo the generator mirrored through from the front."""
    vc = vertex_colours(obj, texture)
    edges = edges_of(obj)
    shorts_t = atlas.carry(shorts_v[:, None].astype(np.float64))[..., 0] > 0.5
    back = (N[..., 1] > 0.05) & shorts_t & atlas.covered
    if shorts_t.sum() < 50:
        return texture
    tone = np.median(vc[shorts_v], axis=0)
    lum = texture[..., :3] @ LUMA
    bright = F.smoothstep(tone @ LUMA + 0.08, tone @ LUMA + 0.2, lum) * back
    bright = np.clip(F.blur(bright, 3) * 2.5, 0, 1) * back
    out = texture.copy()
    slow = atlas.carry(smooth_over_surface(vc, edges, 6))
    calm = np.clip(slow, 0, tone * 1.3)
    fine = np.clip(texture[..., :3] - slow, -0.02, 0.02)
    out[..., :3] = texture[..., :3] * (1 - bright[..., None]) + (calm + fine) * bright[..., None]
    # The generator lifts black shorts to a mid grey that reads, under the arena's light, as see-through.
    soft = np.clip(F.blur(shorts_t.astype(np.float64), 2), 0, 1)[..., None]
    out[..., :3] *= 1 - (1 - darken) * soft
    log(f"shorts: {int((bright > 0.5).sum())} bright texels painted out on the back")
    return out


def shorts_vertices(obj, vc, h, f):
    """The shorts: black and cool, where skin in shadow is as dark but warm (red well over blue), between the hem and the waistband."""
    co = F.coords(obj)
    vc = smooth_over_surface(vc, edges_of(obj), 3)
    lum = vc @ LUMA
    crotch = f["crotch"][1]
    band = (co[:, 2] > crotch - 0.12 * h) & (co[:, 2] < crotch + 0.15 * h)
    warmth = vc[:, 0] / (vc[:, 2] + 0.01)
    return band & (lum < 0.2) & (warmth < 1.3)


def heal_contact(texture, atlas, obj, contact, log):
    """
    Repaints skin a hand lay against in the photograph: the fist and forearm are painted on
    the hip there, and the guard uncovers them. The colour round the patch is carried in
    over the surface, and the patch keeps only a little of its own detail.
    """
    if contact is None or contact.max() < 0.5:
        return texture
    vc = vertex_colours(obj, texture)
    edges = edges_of(obj)
    known = (contact < 0.05).astype(np.float64)
    base = np.median(vc[contact > 0.5], axis=0)
    filled = T.spread_tone(vc, known, edges, base, steps=200, pull=0.0)
    slow = smooth_over_surface(vc, edges, 6)
    k = atlas.carry(contact[:, None])[..., 0]
    cov = atlas.covered & (k > 0.01)
    fill_t = atlas.carry(filled)[cov]
    slow_t = atlas.carry(slow)[cov]
    detail = texture[cov][:, :3] - slow_t
    out = texture.copy()
    out[cov, :3] = texture[cov][:, :3] * (1 - k[cov, None]) + np.clip(fill_t + 0.35 * detail, 0, 1) * k[cov, None]
    log(f"repainted {int((contact > 0.5).sum())} vertices a hand lay against")
    return out


def retexture(obj, image_path, out_path, photo_path, W, names, f, h, cfg, log, contact=None):
    texture = F.load_image(image_path)
    size = texture.shape[0]
    atlas = Atlas(obj, size)
    co = F.coords(obj)
    nv = vertex_normals(obj)
    P = atlas.carry(co)
    N = atlas.carry(nv)
    N /= np.maximum(np.linalg.norm(N, axis=-1, keepdims=True), 1e-6)
    shorts_v = shorts_vertices(obj, vertex_colours(obj, texture), h, f)
    log(f"shorts found on {int(shorts_v.sum())} vertices")

    gen = cfg.get("generated", {})
    texture = clean_shorts(texture, atlas, obj, P, N, shorts_v, log, darken=gen.get("shorts", 0.7))
    texture = heal_contact(texture, atlas, obj, contact, log)
    # Evened before the photograph goes on, against the tones the photograph gives the front, so that where
    # the photograph fades out it fades into skin of its own colour, not into the generator's.
    front = Front(co, atlas.tri_v, h)
    photo = F.load_image(photo_path)
    first, _ = project_photo(texture, atlas, P, N, front, photo, f, h, log, strength=gen.get("photo", 1.0))
    texture = even_skin(texture, atlas, obj, P, N, W, names, shorts_v, f, h, log, legs=gen.get("legs", 0.5), arms=gen.get("arms", 0.5), reference=first)
    texture, weight = project_photo(texture, atlas, P, N, front, photo, f, h, lambda *_: None, strength=gen.get("photo", 1.0))
    if gen.get("debug"):
        F.save_image(out_path.replace(".png", "-weight.png"), np.repeat(weight[..., None], 3, axis=2))
    texture[..., :3] = T.pad(texture[..., :3], atlas.covered, rounds=16)
    F.save_image(out_path, texture)
    return out_path
