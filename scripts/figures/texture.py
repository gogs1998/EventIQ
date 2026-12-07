"""
Paints the fighter's own photograph onto the body, and everything the photograph
never saw in the fighter's own skin tones. Runs inside Blender's Python.
"""
import numpy as np

import figlib as F


def relight(photo, cfg):
    """
    Takes the studio lighting out of the portrait, as far as one picture allows.
    These portraits are lit hard from one side and fall to black at the edges; on a
    body that is lit again in the arena, that reads as dirt. The slow part of the
    brightness is pulled level, features and muscle left alone, and skin lifted out
    of deep shadow is given back the colour the shadow took. Hair is left as it is.
    """
    rgb, alpha = photo[..., :3], photo[..., 3]
    weights = np.array([0.299, 0.587, 0.114])
    lum = rgb @ weights
    radius = cfg.get("relight_radius", 60)
    strength = cfg.get("relight", 0.75)
    solid = (alpha > 0.9).astype(np.float64)
    cover = F.blur(solid, radius) + 1e-4
    slow = F.blur(lum * solid, radius) / cover
    skin = (alpha > 0.95) & (lum > 0.12)
    target = np.median(lum[skin])
    tone = np.median(rgb[skin & (lum > target * 0.8) & (lum < target * 1.4)], axis=0)
    gain = np.clip(target / np.maximum(slow, 0.02), 0.6, cfg.get("relight_max", 2.4)) ** strength
    keep = np.zeros_like(lum)
    for polygon in cfg.get("hair", []):
        keep = np.maximum(keep, F.blur(F.polygon_mask(lum.shape, polygon), 10))
    gain = 1 + (gain - 1) * (1 - keep)
    lit = rgb * gain[..., None]
    # Deep shadow is nearly grey; lifted, it wants its colour back.
    lifted = F.smoothstep(1.1, 1.7, gain)[..., None] * cfg.get("recolour", 0.8)
    hue = tone[None, None, :] * ((lit @ weights) / (tone @ weights))[..., None]
    lit = lit * (1 - lifted) + hue * lifted
    # Sweat under a studio flash is a white streak; on a body that is lit again it is a scar.
    knee = target * cfg.get("highlight_knee", 1.45)
    now = lit @ weights
    over = np.maximum(now - knee, 0)
    squeezed = knee + over / (1 + over / (target * 0.5))
    shine = np.where(now > knee, squeezed / np.maximum(now, 1e-4), 1.0) * (1 - keep) + keep
    lit = lit * shine[..., None]
    out = photo.copy()
    out[..., :3] = np.clip(lit, 0, 1)
    return out, slow / target


def photo_weight(photo, excludes):
    """How far each pixel of the photograph can be trusted to be the fighter's skin."""
    alpha = photo[..., 3]
    solid = F.smoothstep(0.55, 0.98, F.blur(alpha, 5) * (alpha > 0.9))
    for polygon in excludes:
        solid *= 1 - F.blur(F.polygon_mask(alpha.shape, polygon), 6)
    h = alpha.shape[0]
    rows = np.arange(h)[:, None]
    solid *= F.smoothstep(h - 1, h - 160, rows)
    return solid


class Projector:
    """The photograph seen from the front of the posed body."""

    def __init__(self, cfg, pairs, photo, weight, light, occluders, face_middle=0.0, neck_z=0.0):
        self.photo = photo
        self.weight = weight
        self.light = light
        self.mirror = cfg.get("mirror", 1.0)
        self.face_middle = face_middle
        self.neck_z = neck_z
        mesh = np.array([p[0] for p in pairs], dtype=np.float64)
        px = np.array([p[1] for p in pairs], dtype=np.float64)
        self.spline = F.Warp(mesh, px, smooth=cfg.get("warp_smooth", 1e-5))
        # A depth picture from the front, a millimetre and a half to the pixel.
        self.res = 1400
        self.origin = np.array([-1.05, cfg["height"] - 1.9])
        self.extent = 2.1
        tris = []
        depth = []
        for co, tri_v in occluders:
            tris.append((co[tri_v][:, :, [0, 2]] - self.origin) / self.extent)
            depth.append(co[tri_v][:, :, 1])
        _, _, self.zbuf = F.raster(np.concatenate(tris), self.res, depth=np.concatenate(depth))

    def __call__(self, position, normal, check_depth=True):
        """Colour and confidence for points on the posed body."""
        h, w = self.weight.shape

        def look(points):
            uv = self.spline(points)
            inside = (uv[:, 0] > 1) & (uv[:, 0] < w - 2) & (uv[:, 1] > 1) & (uv[:, 1] < h - 2)
            return (
                F.sample(self.photo[..., :3], uv[:, 0], uv[:, 1]),
                F.sample(self.weight[..., None], uv[:, 0], uv[:, 1])[:, 0] * inside,
                F.sample(self.light[..., None], uv[:, 0], uv[:, 1])[:, 0],
            )

        colour, trust, light = look(position[:, [0, 2]])
        inside = 1.0
        if self.mirror > 0:
            # One side of the portrait is in deep shadow, where there is no colour left to
            # lift. A body is near enough symmetrical: that side borrows from the lit one.
            # About the body's middle below the neck; about the face's own middle above it, which a turned head moves.
            middle = self.face_middle * F.smoothstep(self.neck_z - 0.03, self.neck_z + 0.03, position[:, 2])
            flipped = position[:, [0, 2]].copy()
            flipped[:, 0] = 2 * middle - flipped[:, 0]
            other, other_trust, other_light = look(flipped)
            borrow = F.smoothstep(0.08, 0.4, other_light - light) * self.mirror
            borrow = np.maximum(borrow, 1 - trust) * other_trust
            colour = colour * (1 - borrow[:, None]) + other * borrow[:, None]
            trust = trust * (1 - borrow) + other_trust * borrow
        facing = F.smoothstep(0.25, 0.7, -normal[:, 1])
        seen = np.ones(len(position))
        if check_depth:
            g = (position[:, [0, 2]] - self.origin) / self.extent * self.res
            col = np.clip(g[:, 0].astype(int), 0, self.res - 1)
            row = np.clip(self.res - 1 - g[:, 1].astype(int), 0, self.res - 1)
            seen = (position[:, 1] <= self.zbuf[row, col] + 0.012).astype(np.float64)
        return colour, trust * inside * facing * seen


def spread_tone(colour, known, edges, base, steps=260, pull=0.04):
    """
    Carries the photographed skin outwards over the surface to where the camera
    never saw: each unknown vertex takes its neighbours' average, drifting back
    to the fighter's overall tone the further it is from anything photographed.
    """
    n = len(colour)
    tone = np.where(known[:, None] > 0.5, colour, base[None, :])
    fixed = known > 0.5
    a, b = edges[:, 0], edges[:, 1]
    degree = np.zeros(n)
    np.add.at(degree, a, 1)
    np.add.at(degree, b, 1)
    degree = np.maximum(degree, 1)[:, None]
    for _ in range(steps):
        total = np.zeros_like(tone)
        np.add.at(total, a, tone[b])
        np.add.at(total, b, tone[a])
        mean = total / degree
        mean = mean * (1 - pull) + base[None, :] * pull
        tone = np.where(fixed[:, None], tone, mean)
    return tone


def grain(size, seed, scale=3):
    """Fine skin grain, so painted skin does not sit beside photographed skin like plastic."""
    rng = np.random.default_rng(seed)
    fine = F.blur(rng.standard_normal((size, size)), 1.2)
    coarse = F.blur(rng.standard_normal((size, size)), scale * 3)
    fine /= fine.std()
    coarse /= coarse.std()
    return fine * 0.6 + coarse * 0.4


def pad(image, covered, rounds=12):
    """Bleeds colour outwards past each island's edge so a filtered sample never picks up emptiness."""
    out = image.copy()
    have = covered.copy()
    for _ in range(rounds):
        total = np.zeros_like(out)
        count = np.zeros(have.shape)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            shifted = np.roll(out, (dy, dx), axis=(0, 1))
            shifted_have = np.roll(have, (dy, dx), axis=(0, 1))
            total += shifted * shifted_have[..., None]
            count += shifted_have
        new = (~have) & (count > 0)
        out[new] = total[new] / count[new][:, None]
        have |= new
    return out


def paint_body(cfg, body, projector, base_colour, size, log, head_weight=None):
    tri_v, tri_uv = F.triangles(body)
    co, no = F.posed(body)
    owner, bary, _ = F.raster(tri_uv, size)
    covered = owner >= 0
    position = F.interp(owner, bary, tri_v, co)[covered]
    normal = F.interp(owner, bary, tri_v, no)[covered]
    normal /= np.maximum(np.linalg.norm(normal, axis=1, keepdims=True), 1e-9)
    colour, w = projector(position, normal)

    # Confidence falls away softly, and only ever inwards.
    wmap = np.zeros((size, size))
    wmap[covered] = w
    soft = F.blur(wmap, cfg.get("feather", 10) * size / 2048)
    wmap = np.minimum(wmap, soft * soft)
    w = wmap[covered]

    v_colour, v_w = projector(co, no)
    sure = v_w > 0.85
    lum = v_colour @ np.array([0.299, 0.587, 0.114])
    pick = sure & (lum > np.quantile(lum[sure], 0.45)) & (lum < np.quantile(lum[sure], 0.9))
    base = np.median(v_colour[pick], axis=0)
    log(f"skin tone {np.round(base, 3)} from {int(pick.sum())} vertices")
    mesh = body.data
    edges = np.empty(len(mesh.edges) * 2, dtype=np.int32)
    mesh.edges.foreach_get("vertices", edges)
    tone_v = spread_tone(v_colour, v_w, edges.reshape(-1, 2), base, pull=cfg.get("tone_pull", 0.02))
    scalp = cfg.get("scalp")
    if scalp:
        # Hair the camera never saw: the crown and the back of the head, behind a hairline that falls from the forehead to the nape.
        rest = F.coords(body)
        line = scalp["front_z"] - scalp["slope"] * (rest[:, 1] - scalp["front_y"])
        on_head = head_weight if head_weight is not None else 1.0
        hair = F.smoothstep(-scalp.get("fade", 0.02), scalp.get("fade", 0.02), rest[:, 2] - line) * on_head
        hair_tone = np.array(scalp["colour"]) if "colour" in scalp else base * np.array(scalp["tint"])
        tone_v = tone_v * (1 - hair[:, None]) + hair_tone[None, :] * hair[:, None]
    tone = F.interp(owner, bary, tri_v, tone_v)[covered]

    # The base body's own painted shading, kept as relief on the skin the photograph does not reach.
    h = base_colour.shape[0]
    base_small = base_colour[..., :3]
    if h != size:
        ys = (np.arange(size) + 0.5) * h / size
        xs = (np.arange(size) + 0.5) * h / size
        gx, gy = np.meshgrid(xs, ys)
        base_small = F.sample(base_small, gx, gy)
    painted = base_small[covered]
    chroma = painted.max(axis=1) - painted.min(axis=1)
    skin = chroma > 0.08
    mean = np.median(painted[skin], axis=0)
    ratio = np.where(skin[:, None], painted / mean, 1.0)
    ratio = np.clip(ratio, 0.55, 1.35) ** cfg.get("relief", 0.9)
    noise = grain(size, 7)[covered]
    fill = tone * ratio * (1 + cfg.get("grain", 0.035) * noise[:, None])

    out = np.zeros((size, size, 3))
    out[covered] = colour * w[:, None] + fill * (1 - w[:, None])
    out = pad(out, covered)
    return np.clip(out, 0, 1), wmap, base


def paint_eyes(eyes, projector, size=256):
    """
    The eyeballs take the photograph's own eyes. Their uv is remade here as a plain
    view from the front, one eye in each half of a small picture.
    """
    co, no = F.posed(eyes)
    mesh = eyes.data
    rest = F.coords(eyes)
    uv_layer = mesh.uv_layers[0]
    uv = np.zeros((len(mesh.loops), 2))
    loop_vert = np.empty(len(mesh.loops), dtype=np.int32)
    mesh.loops.foreach_get("vertex_index", loop_vert)
    for half, pick in ((0, rest[:, 0] < 0), (1, rest[:, 0] >= 0)):
        lo = rest[pick][:, [0, 2]].min(axis=0)
        hi = rest[pick][:, [0, 2]].max(axis=0)
        span = (hi - lo).max()
        local = (rest[:, [0, 2]] - (lo + hi) / 2) / span * 0.92 + 0.5
        chosen = pick[loop_vert]
        uv[chosen, 0] = (local[loop_vert[chosen], 0] + half) / 2
        uv[chosen, 1] = local[loop_vert[chosen], 1]
    uv_layer.data.foreach_set("uv", uv.ravel())
    while len(mesh.uv_layers) > 1:
        mesh.uv_layers.remove(mesh.uv_layers[-1])
    tri_v, tri_uv = F.triangles(eyes)
    front = no[tri_v].mean(axis=1)[:, 1] < 0
    square = tri_uv * np.array([1.0, 0.5])
    owner, bary, _ = F.raster(square[front], size)
    covered = owner >= 0
    position = F.interp(owner, bary, tri_v[front], co)[covered]
    normal = np.tile(np.array([0.0, -1.0, 0.0]), (len(position), 1))
    colour, _ = projector(position, normal, check_depth=False)
    out = np.zeros((size, size, 3))
    out[covered] = colour
    out = pad(out, covered, rounds=24)
    return out[size // 2 :]
