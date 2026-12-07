"""
The figure's movement, written here rather than retargeted: a fight stance with a
light bounce, a step in, a stare-down that breathes and shifts its weight, and
the step back out. Runs inside Blender's Python.

Feet are placed, not animated: each frame the ball of each foot is put where it
should be on the canvas and the leg is solved back to the hip, so a planted foot
cannot slide. A step moves the body, never the root, so the browser never has
to move a figure to match its feet.

Lengths are in metres on a 1.85m body and scale with the fighter's height.
"""
import math

import bpy
from mathutils import Matrix, Vector

FPS = 24
# The thumb's fold: swung across the palm, then curled at each joint, in degrees.
THUMB = [40.0, -30.0, -40.0, -50.0]
STEP = 0.30  # how far the step-in carries the body forward
X = Vector((1, 0, 0))
Y = Vector((0, 1, 0))
Z = Vector((0, 0, 1))


def ease(u, a=0.0, b=1.0):
    t = min(max((u - a) / (b - a), 0.0), 1.0)
    return t * t * (3 - 2 * t)


def rz(deg):
    return Matrix.Rotation(math.radians(deg), 3, "Z")


def basis(forward, up):
    f = Vector(forward).normalized()
    u = Vector(up)
    u = (u - f * u.dot(f)).normalized()
    s = f.cross(u)
    return Matrix((f, u, s)).transposed()


class Rig:
    def __init__(self, arm, height, mirror):
        self.arm = arm
        self.k = height / 1.85
        self.m = -1 if mirror else 1
        self.lead, self.rear = ("r", "l") if mirror else ("l", "r")
        self.pb = arm.pose.bones
        self.rest = {b.name: b.matrix_local.copy() for b in arm.data.bones}
        self.rest_head = {b.name: b.head_local.copy() for b in arm.data.bones}
        for pb in self.pb:
            pb.rotation_mode = "QUATERNION"
        self.last = {}
        self.dorsal = {}
        for side in ("l", "r"):
            wrist = self.rest_head[f"hand_{side}"]
            forward = (self.rest_head[f"middle_01_{side}"] - wrist).normalized()
            across = self.rest_head[f"pinky_01_{side}"] - self.rest_head[f"index_01_{side}"]
            d = forward.cross(across).normalized()
            self.dorsal[side] = d if d.z > 0 else -d

    # --- small tools -----------------------------------------------------

    def update(self):
        bpy.context.view_layer.update()

    def turn(self, name, rotation):
        """Turns a bone about its own head by a rotation given in the armature's axes."""
        pb = self.pb[name]
        head = pb.matrix.to_translation()
        pb.matrix = Matrix.Translation(head) @ rotation.to_4x4() @ Matrix.Translation(-head) @ pb.matrix
        self.update()

    def turn_axis(self, name, axis, deg):
        self.turn(name, Matrix.Rotation(math.radians(deg), 3, Vector(axis)))

    def aim(self, name, direction):
        """Swings a bone to point along a direction, with no more twist than the swing needs."""
        pb = self.pb[name]
        now = (pb.tail - pb.head).normalized()
        self.turn(name, now.rotation_difference(Vector(direction).normalized()).to_matrix())

    def orient(self, name, rotation):
        """Gives a bone an absolute orientation: `rotation` applied to how it rests."""
        pb = self.pb[name]
        head = pb.matrix.to_translation()
        pb.matrix = Matrix.Translation(head) @ (rotation @ self.rest[name].to_3x3()).to_4x4()
        self.update()

    def two_bone(self, upper, lower, end, target, pole):
        """Solves a limb: `end` is the bone whose head must land on `target`; the middle joint bends towards `pole`."""
        root = self.pb[upper].matrix.to_translation()
        l1 = (self.rest_head[lower] - self.rest_head[upper]).length
        l2 = (self.rest_head[end] - self.rest_head[lower]).length
        to = Vector(target) - root
        d = min(to.length, (l1 + l2) * 0.999)
        along = to.normalized()
        a = (l1 * l1 - l2 * l2 + d * d) / (2 * d)
        h = math.sqrt(max(l1 * l1 - a * a, 0.0))
        bend = Vector(pole)
        bend = (bend - along * bend.dot(along)).normalized()
        joint = root + along * a + bend * h
        self.aim(upper, joint - root)
        self.aim(lower, root + along * d - joint)

    # --- one pose --------------------------------------------------------

    def apply(self, p):
        k, m = self.k, self.m
        for pb in self.pb:
            pb.matrix_basis = Matrix.Identity(4)
        self.update()

        # Hips: where the weight is, and how far the body is bladed.
        yaw = p["yaw"] * m
        pelvis = self.pb["pelvis"]
        head = self.rest_head["pelvis"]
        moved = head + Vector((p["dx"] * m, p["dy"], p["dz"])) * k
        side_axis = rz(yaw) @ X
        fore_axis = rz(yaw) @ -Y
        spin = Matrix.Rotation(math.radians(p["roll"] * m), 3, fore_axis) @ Matrix.Rotation(math.radians(p["hip_lean"]), 3, side_axis) @ rz(yaw)
        pelvis.matrix = Matrix.Translation(moved) @ spin.to_4x4() @ Matrix.Translation(-head) @ self.rest["pelvis"]
        self.update()

        # Spine: the twist back towards the opponent and the lean, shared over three joints.
        for name, share in (("spine_01", 0.3), ("spine_02", 0.35), ("spine_03", 0.35)):
            self.turn(name, rz(p["twist"] * m * share))
            self.turn_axis(name, side_axis, p["lean"] * share)
        self.turn_axis("spine_03", side_axis, -p["breath"] * 1.4)

        # Head: looks at the opponent whatever the shoulders are doing.
        look = rz(p["head_yaw"] * m) @ Matrix.Rotation(math.radians(p["head_pitch"]), 3, "X") @ Matrix.Rotation(math.radians(p["head_tilt"] * m), 3, "Y")
        neck = self.pb["neck_01"]
        carried = (neck.matrix.to_3x3() @ self.rest["neck_01"].to_3x3().inverted()).to_quaternion()
        self.orient("neck_01", carried.slerp(look.to_quaternion(), 0.5).to_matrix())
        self.orient("Head", look)

        # Shoulders.
        chest = self.pb["spine_03"].matrix.to_3x3() @ self.rest["spine_03"].to_3x3().inverted()
        chest_fore = chest @ -Y
        for side, sign, shrug in ((self.lead, m, p["shrug_lead"]), (self.rear, -m, p["shrug_rear"])):
            self.turn_axis(f"clavicle_{side}", chest_fore, sign * (shrug + p["breath"] * 1.5))

        # Arms: fists placed from the base of the neck, elbows hung under them.
        neck_base = self.pb["neck_01"].matrix.to_translation()
        for side, sign, key in ((self.lead, m, "lead"), (self.rear, -m, "rear")):
            offset = Vector(p[f"{key}_hand"])
            target = neck_base + Vector((offset.x * m, offset.y, offset.z)) * k
            pole = Vector(p[f"{key}_elbow"])
            pole.x *= m
            self.two_bone(f"upperarm_{side}", f"lowerarm_{side}", f"hand_{side}", target, pole)
            fwd = Vector(p[f"{key}_fist"])
            fwd.x *= m
            back = Vector(p[f"{key}_knuckles"])
            back.x *= m
            rest_fwd = (self.rest_head[f"middle_01_{side}"] - self.rest_head[f"hand_{side}"]).normalized()
            turn = basis(fwd, back) @ basis(rest_fwd, self.dorsal[side]).inverted()
            self.orient(f"hand_{side}", turn)
            self.fist(side, turn, p["grip"])

        # Legs: the ball of each foot is put down, and the leg found from it.
        for side, key in ((self.lead, "lead"), (self.rear, "rear")):
            ball = Vector((p[f"{key}_foot"][0] * m, p[f"{key}_foot"][1], 0)) * k
            ball.z = self.rest_head[f"ball_{side}"].z + p[f"{key}_lift"] * k
            foot_yaw = p[f"{key}_foot_yaw"] * m
            heel = Matrix.Rotation(math.radians(p[f"{key}_heel"]), 3, "X")
            turn = rz(foot_yaw) @ heel
            ankle = ball + turn @ (self.rest_head[f"foot_{side}"] - self.rest_head[f"ball_{side}"])
            sign = 1 if side == "l" else -1
            pole = rz(foot_yaw) @ Vector((0.25 * sign * (1 if foot_yaw * sign >= 0 else 0.4), -1, 0.1))
            self.two_bone(f"thigh_{side}", f"calf_{side}", f"foot_{side}", ankle, pole)
            self.orient(f"foot_{side}", turn)
            self.orient(f"ball_{side}", rz(foot_yaw))

    def fist(self, side, hand_turn, grip):
        rest_fwd = (self.rest_head[f"middle_01_{side}"] - self.rest_head[f"hand_{side}"]).normalized()
        hinge = hand_turn @ self.dorsal[side].cross(rest_fwd)
        for finger in ("index", "middle", "ring", "pinky"):
            for joint, angle in (("01", 72), ("02", 88), ("03", 55)):
                self.turn_axis(f"{finger}_{joint}_{side}", hinge, angle * grip)
        # The thumb folds across the front of the fingers.
        thumb_dir = (self.rest_head[f"thumb_02_{side}"] - self.rest_head[f"thumb_01_{side}"]).normalized()
        across = hand_turn @ self.dorsal[side]
        to_palm = hand_turn @ self.dorsal[side].cross(thumb_dir)
        sign = 1 if side == "l" else -1
        self.turn_axis(f"thumb_01_{side}", across, sign * THUMB[0] * grip)
        self.turn_axis(f"thumb_01_{side}", to_palm, THUMB[1] * grip)
        self.turn_axis(f"thumb_02_{side}", to_palm, THUMB[2] * grip)
        self.turn_axis(f"thumb_03_{side}", to_palm, THUMB[3] * grip)

    def key(self, frame):
        for pb in self.pb:
            q = pb.rotation_quaternion.copy()
            last = self.last.get(pb.name)
            if last is not None and last.dot(q) < 0:
                q = -q
                pb.rotation_quaternion = q
            self.last[pb.name] = q
            pb.keyframe_insert("rotation_quaternion", frame=frame)
        self.pb["pelvis"].keyframe_insert("location", frame=frame)


# --- the poses ---------------------------------------------------------------

GUARD = {
    "dx": 0.0, "dy": 0.0, "dz": -0.065, "yaw": -30.0, "roll": 0.0, "hip_lean": 2.0,
    "twist": 8.0, "lean": 8.0, "breath": 0.0,
    "head_yaw": -5.0, "head_pitch": 7.0, "head_tilt": 0.0,
    "shrug_lead": 7.0, "shrug_rear": 5.0,
    "lead_hand": (0.07, -0.33, -0.02), "rear_hand": (-0.135, -0.14, -0.035),
    "lead_elbow": (0.35, 0.1, -1.0), "rear_elbow": (-0.45, 0.25, -1.0),
    "lead_fist": (-0.1, -0.35, 0.93), "lead_knuckles": (0.6, -0.75, -0.2),
    "rear_fist": (0.1, -0.3, 0.95), "rear_knuckles": (-0.7, -0.65, -0.2),
    "grip": 1.0,
    "lead_foot": (0.13, -0.275), "lead_foot_yaw": -10.0, "lead_heel": 3.0, "lead_lift": 0.0,
    "rear_foot": (-0.15, 0.20), "rear_foot_yaw": -46.0, "rear_heel": 13.0, "rear_lift": 0.0,
}

STARE = {
    "dx": 0.0, "dy": -STEP, "dz": -0.035, "yaw": -24.0, "roll": 0.0, "hip_lean": 1.0,
    "twist": 6.0, "lean": 5.0, "breath": 0.0,
    "head_yaw": -7.0, "head_pitch": 1.0, "head_tilt": 0.0,
    "shrug_lead": 2.0, "shrug_rear": 2.0,
    "lead_hand": (0.14, -0.25, -0.22), "rear_hand": (-0.13, -0.2, -0.19),
    "lead_elbow": (0.7, 0.45, -1.0), "rear_elbow": (-0.7, 0.5, -1.0),
    "lead_fist": (-0.25, -0.6, 0.75), "lead_knuckles": (0.55, -0.6, -0.5),
    "rear_fist": (0.25, -0.6, 0.75), "rear_knuckles": (-0.55, -0.6, -0.5),
    "grip": 1.0,
    "lead_foot": (0.12, -0.235 - STEP), "lead_foot_yaw": -8.0, "lead_heel": 0.0, "lead_lift": 0.0,
    "rear_foot": (-0.14, 0.13 - STEP), "rear_foot_yaw": -40.0, "rear_heel": 6.0, "rear_lift": 0.0,
}


def blend(a, b, t):
    out = {}
    for key in a:
        if isinstance(a[key], tuple):
            out[key] = tuple(x + (y - x) * t for x, y in zip(a[key], b[key]))
        else:
            out[key] = a[key] + (b[key] - a[key]) * t
    return out


def add(p, key, value):
    if isinstance(p[key], tuple):
        p[key] = tuple(x + y for x, y in zip(p[key], value))
    else:
        p[key] += value


def idle(t, style):
    """The stance, bouncing. `style` holds the loop's length and how lively this fighter is."""
    length = style["idle"]
    w = math.tau * t / length
    amp = style["bounce"]
    p = dict(GUARD)
    add(p, "dz", 0.013 * amp * math.cos(4 * w))
    add(p, "dy", 0.014 * math.sin(w))
    add(p, "dx", 0.007 * math.sin(w + 1.0))
    add(p, "lead_heel", 3.5 * amp * (0.5 + 0.5 * math.cos(4 * w + math.pi)))
    add(p, "rear_heel", 4.5 * amp * (0.5 + 0.5 * math.cos(4 * w + math.pi)))
    add(p, "lead_hand", (0.0, 0.018 * math.sin(w + 0.4), 0.009 * math.cos(4 * w - 0.7)))
    add(p, "rear_hand", (0.0, 0.006 * math.sin(w + 2.0), 0.007 * math.cos(4 * w - 1.1)))
    add(p, "twist", 2.5 * math.sin(w))
    add(p, "head_pitch", 1.0 * math.sin(2 * w))
    add(p, "head_tilt", 1.2 * math.sin(w + 0.5))
    add(p, "shrug_lead", 1.5 * math.sin(2 * w))
    add(p, "shrug_rear", 1.5 * math.sin(2 * w + 1.3))
    return p


def window(t, start, length):
    u = (t - start) / length
    return math.sin(math.pi * u) ** 2 if 0 < u < 1 else 0.0


def stare(t, style):
    """Squared up and still: breath, a slow shift of weight, and now and then a roll of the shoulders or a feint."""
    length = style["stare"]
    w = math.tau * t / length
    p = dict(STARE)
    breath = math.sin(2 * w)
    add(p, "breath", breath)
    add(p, "dz", 0.003 * breath)
    add(p, "lead_hand", (0, 0, 0.004 * breath))
    add(p, "rear_hand", (0, 0, 0.004 * breath))
    shift = math.sin(w)
    add(p, "dx", 0.02 * shift)
    add(p, "roll", 1.6 * shift)
    add(p, "head_tilt", -1.2 * shift + 0.6 * math.sin(3 * w))
    add(p, "dy", -0.012 * math.sin(2 * w + 1.0))
    add(p, "head_yaw", 1.5 * math.sin(w + 2.0))
    add(p, "rear_heel", 3.0 * (0.5 - 0.5 * shift))
    # A roll of the shoulders.
    start, span = style["roll_at"] * length, 1.3
    e = window(t, start, span)
    swing = math.sin(math.tau * (t - start) / span) * e
    add(p, "twist", 7.0 * swing)
    add(p, "shrug_lead", 7.0 * e)
    add(p, "shrug_rear", 5.0 * window(t, start + 0.25, span))
    add(p, "head_tilt", 2.5 * swing)
    # A feint: the lead hand flicks out and the weight comes in behind it.
    f = window(t, style["feint_at"] * length, 0.55)
    add(p, "lead_hand", (-0.03 * f, -0.13 * f, 0.07 * f))
    add(p, "dy", -0.03 * f)
    add(p, "lean", 3.5 * f)
    add(p, "dz", -0.012 * f)
    return p


def step_in(u, style):
    """From the bounce to the stare-down: lead foot, the weight, then the rear foot closing up."""
    a = idle(0.0, style)
    b = stare(0.0, style)
    p = blend(a, b, ease(u, 0.05, 0.95))
    p["dy"] = a["dy"] + (b["dy"] - a["dy"]) * ease(u, 0.12, 0.88)
    add(p, "dz", -0.022 * math.sin(math.pi * u))
    for key, (start, end), lift in (("lead", (0.04, 0.46), 0.05), ("rear", (0.5, 0.93), 0.035)):
        g = ease(u, start, end)
        p[f"{key}_foot"] = tuple(x + (y - x) * g for x, y in zip(a[f"{key}_foot"], b[f"{key}_foot"]))
        p[f"{key}_foot_yaw"] = a[f"{key}_foot_yaw"] + (b[f"{key}_foot_yaw"] - a[f"{key}_foot_yaw"]) * g
        p[f"{key}_lift"] = lift * math.sin(math.pi * g)
    return p


STYLES = {
    # Never in step with each other: different loop lengths, a different moment for each flourish.
    "red": {"idle": 2.2, "stare": 8.0, "bounce": 1.0, "roll_at": 0.60, "feint_at": 0.24, "step": 1.15},
    "blue": {"idle": 2.5, "stare": 9.2, "bounce": 0.85, "roll_at": 0.28, "feint_at": 0.70, "step": 1.25},
}


def clips(style):
    """name -> (seconds, pose at a time)."""
    return {
        "Idle": (style["idle"], lambda t: idle(t, style)),
        "StepIn": (style["step"], lambda t: step_in(t / style["step"], style)),
        "Stare": (style["stare"], lambda t: stare(t, style)),
        "StepBack": (style["step"], lambda t: step_in(1 - t / style["step"], style)),
    }


def bake(arm, height, corner, log=print):
    """Writes every clip onto the armature as an action of its own, each on an NLA track for the exporter."""
    scene = bpy.context.scene
    scene.render.fps = FPS
    rig = Rig(arm, height, mirror=(corner == "blue"))
    arm.animation_data_create()
    made = []
    for name, (seconds, pose) in clips(STYLES[corner]).items():
        action = bpy.data.actions.new(name)
        arm.animation_data.action = action
        frames = round(seconds * FPS)
        rig.last = {}
        for frame in range(frames + 1):
            rig.apply(pose(seconds * frame / frames))
            rig.key(frame)
        made.append((action, frames))
        log(f"{name}: {frames} frames")
    arm.animation_data.action = None
    for action, frames in made:
        track = arm.animation_data.nla_tracks.new()
        track.name = action.name
        strip = track.strips.new(action.name, 0, action)
        strip.name = action.name
        track.mute = True
    for pb in arm.pose.bones:
        pb.matrix_basis = Matrix.Identity(4)
    return rig
