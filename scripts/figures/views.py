"""Turntable and close-up renders of a figure, for looking at. Cycles on the CPU: there is no GPU to ask."""
import math
import os

import bpy
from mathutils import Vector

import figlib as F


def _clear_lights():
    for obj in list(bpy.data.objects):
        if obj.type in ("LIGHT", "CAMERA") or obj.name.startswith("view_"):
            bpy.data.objects.remove(obj)


def _light(name, kind, location, energy, colour=(1, 1, 1), size=1.0, target=(0, 0, 1.2)):
    data = bpy.data.lights.new(name, kind)
    data.energy = energy
    data.color = colour
    if kind == "AREA":
        data.size = size
    if kind == "SPOT":
        data.spot_size = math.radians(55)
        data.spot_blend = 0.5
    obj = bpy.data.objects.new(name, data)
    obj.location = location
    direction = Vector(target) - Vector(location)
    obj.rotation_euler = direction.to_track_quat("-Z", "Y").to_euler()
    bpy.context.scene.collection.objects.link(obj)
    return obj


def lighting(mode):
    scene = bpy.context.scene
    _clear_lights()
    world = scene.world or bpy.data.worlds.new("w")
    scene.world = world
    world.use_nodes = True
    bg = world.node_tree.nodes["Background"]
    if mode == "neutral":
        bg.inputs[0].default_value = (0.75, 0.75, 0.78, 1)
        bg.inputs[1].default_value = 0.35
        _light("key", "AREA", (1.5, -3, 2.6), 260, size=2.5)
        _light("fill", "AREA", (-2.5, -1, 1.5), 60, size=3)
    else:
        bg.inputs[0].default_value = (0.01, 0.012, 0.02, 1)
        bg.inputs[1].default_value = 1.0
        _light("key", "SPOT", (0.6, -2.4, 3.8), 1500, colour=(1, 0.95, 0.86))
        _light("rim_red", "AREA", (-2.2, 1.6, 1.8), 220, colour=(1, 0.12, 0.1), size=1.2)
        _light("rim_blue", "AREA", (2.2, 1.6, 1.8), 220, colour=(0.15, 0.35, 1), size=1.2)
        _light("bounce", "AREA", (0, -2.5, 0.8), 160, colour=(0.9, 0.85, 0.8), size=3)
    scene.view_settings.view_transform = "Standard"


def shots(height):
    """name -> (angle round the figure in degrees, 0 = front; look-at height; distance; lens)."""
    return {
        "front": (0, height * 0.52, 6.2, 85),
        "three-quarter": (35, height * 0.52, 6.2, 85),
        "side": (90, height * 0.52, 6.2, 85),
        "back": (180, height * 0.52, 6.2, 85),
        "face": (0, height - 0.13, 1.6, 85),
        "face-three-quarter": (40, height - 0.13, 1.6, 85),
        "face-side": (90, height - 0.13, 1.6, 85),
        "bust": (0, height - 0.32, 3.0, 85),
        # Where the spectator stands: red is seen from its right, blue from its left.
        "viewer-red": (-90, height * 0.52, 6.2, 85),
        "viewer-blue": (90, height * 0.52, 6.2, 85),
        "open-red": (-55, height * 0.52, 6.2, 85),
        "open-blue": (55, height * 0.52, 6.2, 85),
        "hands-red": (-35, height - 0.5, 1.5, 85),
        "hands-blue": (35, height - 0.5, 1.5, 85),
        "close-red": (-65, height - 0.2, 2.2, 85),
        "close-blue": (65, height - 0.2, 2.2, 85),
    }


def render(out_dir, prefix, height, names=None, samples=24, size=(540, 960), modes=("neutral",), frame=None, offset=(0, 0, 0)):
    scene = bpy.context.scene
    F.cycles(scene, samples)
    scene.cycles.use_denoising = True
    scene.render.film_transparent = False
    if frame is not None:
        scene.frame_set(frame)
    table = shots(height)
    written = []
    for mode in modes:
        lighting(mode)
        cam = bpy.data.objects.new("view_cam", bpy.data.cameras.new("view_cam"))
        scene.collection.objects.link(cam)
        scene.camera = cam
        for name in names or table:
            angle, look, distance, lens = table[name]
            a = math.radians(angle)
            target = Vector((offset[0], offset[1], look))
            cam.location = target + Vector((math.sin(a) * distance, -math.cos(a) * distance, 0.05 * distance))
            cam.rotation_euler = (target - cam.location).to_track_quat("-Z", "Y").to_euler()
            cam.data.lens = lens
            square = name.startswith(("face", "hands", "close")) or name == "bust"
            scene.render.resolution_x = size[0] if not square else 640
            scene.render.resolution_y = size[1] if not square else 640
            scene.render.filepath = os.path.join(out_dir, f"{prefix}-{mode}-{name}.png")
            bpy.ops.render.render(write_still=True)
            written.append(scene.render.filepath)
    return written
