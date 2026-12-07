"""
Builds one fighter's figure from the CC0 base body and the fighter's one photograph.

  blender -b -P scripts/figures/build_figure.py -- --fighter scripts/figures/fighters/<id>.json \
      --base <Superhero_Male_FullBody.gltf> --repo <repo root> --work <scratch dir> [--stage ref|texture|all]

A hand-tuned demo for two invented fighters: each fighter's json carries the
proportions and the landmarks that were adjusted by eye until the face sat right.
"""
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
import texture as T  # noqa: E402
import views as V  # noqa: E402


def arguments():
    argv = sys.argv[sys.argv.index("--") + 1 :]
    out = {"stage": "all"}
    for i in range(0, len(argv), 2):
        out[argv[i].lstrip("-")] = argv[i + 1]
    return out


def reference_views(cfg, work, arm, body):
    """Front views with a known scale, for reading landmarks off."""
    scene = bpy.context.scene
    F.cycles(scene, 12)
    world = bpy.data.worlds.new("w")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs[0].default_value = (1, 1, 1, 1)
    world.node_tree.nodes["Background"].inputs[1].default_value = 0.9
    scene.world = world
    sun = bpy.data.objects.new("sun", bpy.data.lights.new("sun", "SUN"))
    sun.data.energy = 2.0
    sun.rotation_euler = (math.radians(70), 0, math.radians(20))
    scene.collection.objects.link(sun)
    cam = bpy.data.objects.new("cam", bpy.data.cameras.new("cam"))
    scene.collection.objects.link(cam)
    scene.camera = cam
    cam.data.type = "ORTHO"
    h = cfg["height"]
    views = {
        "body": {"centre": [0, h * 0.76], "scale": 1.2, "px": 1200},
        "head": {"centre": [0, h - 0.13], "scale": 0.40, "px": 1200},
    }
    for name, view in views.items():
        cam.location = (view["centre"][0], -5, view["centre"][1])
        cam.rotation_euler = (math.radians(90), 0, 0)
        cam.data.ortho_scale = view["scale"]
        scene.render.resolution_x = scene.render.resolution_y = view["px"]
        scene.render.filepath = os.path.join(work, f"{cfg['id']}-ref-{name}.png")
        bpy.ops.render.render(write_still=True)
    with open(os.path.join(work, f"{cfg['id']}-ref.json"), "w") as f:
        json.dump(views, f)


def similarity(photo, mesh):
    """Least-squares scale and offset taking photograph pixels (x right, y down) to metres (x right, z up)."""
    photo = np.asarray(photo, dtype=np.float64)
    mesh = np.asarray(mesh, dtype=np.float64)
    n = len(photo)
    a = np.zeros((2 * n, 3))
    b = np.zeros(2 * n)
    a[:n, 0] = photo[:, 0]
    a[:n, 1] = 1
    b[:n] = mesh[:, 0]
    a[n:, 0] = -photo[:, 1]
    a[n:, 2] = 1
    b[n:] = mesh[:, 1]
    s, tx, tz = np.linalg.lstsq(a, b, rcond=None)[0]
    return lambda p: np.stack([np.asarray(p)[:, 0] * s + tx, -np.asarray(p)[:, 1] * s + tz], axis=1)


def geometry(cfg, base, stage):
    """The fighter's body: proportions, height, the head moved onto the photograph's features. Returns the landmark pairs the photograph is projected through."""
    arm, body, eyes = F.load_base(base)
    meshes = [body, eyes]
    F.reshape(arm, meshes, cfg["reshape"])
    reference = cfg["head_reference_height"]
    F.scale_all(arm, meshes, reference / F.coords(body)[:, 2].max())
    F.rest_in_a_pose(arm, meshes, body, cfg.get("rest_arms", 62))
    if stage == "ref0":
        return arm, body, eyes, []
    if cfg.get("inflate"):
        F.inflate(body, cfg["inflate"])
    mesh_pts = np.array([p["mesh"] for p in cfg["head"]])
    photo_pts = np.array([p["photo"] for p in cfg["head"]], dtype=np.float64)
    anchors = [i for i, p in enumerate(cfg["head"]) if p["name"] in cfg.get("head_fit", ["pupil_l", "pupil_r", "mouth", "chin", "nose_base"])]
    to_metres = similarity(photo_pts[anchors], mesh_pts[anchors])
    targets = to_metres(photo_pts)
    # A touch larger than life reads better at arm's length on a table; grown from the base of the neck.
    pivot = np.array([0.0, mesh_pts[:, 1].min() - 0.02])
    targets = pivot + (targets - pivot) * cfg.get("head_scale", 1.0)
    # These are thick-necked people and the base is not: the head sits a little lower into the shoulders.
    targets[:, 1] -= cfg.get("head_drop", 0.0)
    F.warp_head(arm, meshes, list(zip(mesh_pts.tolist(), targets.tolist())))
    top = max(p[1] for p, c in zip(targets, cfg["head"]) if c["name"] == "top")
    final = cfg["height"] / top
    F.scale_all(arm, meshes, final)
    names = [p["name"] for p in cfg["head"]]
    cfg["_face_middle"] = float(np.mean([targets[names.index(n)][0] for n in ("nose_base", "mouth", "chin")]) * final)
    cfg["_neck_z"] = float(targets[names.index("chin")][1] * final)
    pairs = [((targets[i] * final).tolist(), cfg["head"][i]["photo"]) for i in range(len(targets))]
    pairs += [(p["mesh"], p["photo"]) for p in cfg.get("body", [])]
    return arm, body, eyes, pairs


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


def textures(cfg, args, arm, body, eyes, pairs, log):
    repo, work = args["repo"], args["work"]
    size = int(args.get("size", 2048))
    photo = F.load_image(os.path.join(repo, cfg["photo"]))
    photo, light = T.relight(photo, cfg)
    weight = T.photo_weight(photo, cfg.get("exclude", []))
    base_dir = os.path.join(os.path.dirname(os.path.dirname(args["base"])), "Textures")
    base_colour = F.load_image(os.path.join(base_dir, "T_Superhero_Male_Ligh.png"))
    occluders = [(F.posed(obj)[0], F.triangles(obj)[0]) for obj in (body, eyes)]
    projector = T.Projector(cfg, pairs, photo, weight, light, occluders, cfg["_face_middle"], cfg["_neck_z"])
    names = F.bone_order(arm)
    head_weight = F.weights(body, names)[:, names.index("Head")]
    colour, wmap, tone = T.paint_body(cfg, body, projector, base_colour, size, log, head_weight)
    body_png = os.path.join(work, f"{cfg['id']}-skin.png")
    F.save_image(body_png, colour)
    F.save_image(os.path.join(work, f"{cfg['id']}-skin-weight.png"), np.repeat(wmap[..., None], 3, axis=2))
    F.save_image(os.path.join(work, f"{cfg['id']}-photo-relit.png"), photo)
    eye_png = os.path.join(work, f"{cfg['id']}-eyes.png")
    F.save_image(eye_png, T.paint_eyes(eyes, projector))
    while len(body.data.uv_layers) > 1:
        body.data.uv_layers.remove(body.data.uv_layers[-1])
    body.data.materials.clear()
    body.data.materials.append(skin_material("Skin", body_png, 0.55))
    eyes.data.materials.clear()
    eyes.data.materials.append(skin_material("Eyes", eye_png, 0.25))
    return tone


def dress(cfg, args, arm, body, eyes, log):
    """Shorts, gloves and hair, then everything joined into the one mesh the browser will skin."""
    F.reset_pose(arm)
    shorts, under_shorts = K.make_shorts(cfg, arm, body)
    gloves, under_gloves = K.make_gloves(cfg, arm, body)
    parts = [shorts, gloves]
    if cfg.get("twists"):
        hair, count = K.make_twists(cfg, arm, body)
        log(f"{count} twists")
        parts.append(hair)
    K.uncover(body, [under_shorts, under_gloves])
    kit_png = os.path.join(args["work"], f"{cfg['id']}-kit.png")
    F.save_image(kit_png, K.kit_picture(cfg))
    kit = skin_material("Kit", kit_png, 0.85)
    for part in parts:
        part.data.materials.append(kit)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in [body, eyes] + parts:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = body
    bpy.ops.object.join()
    body.name = "Figure"
    body.data.name = "Figure"
    for poly in body.data.polygons:
        poly.use_smooth = True
    tris = sum(len(p.vertices) - 2 for p in body.data.polygons)
    log(f"{len(body.data.vertices)} vertices, {tris} triangles")
    return body


def looks(cfg, out, arm, corner):
    """The pictures the figure is judged by: turntables as the photograph stood, then the movement, a pose at a time."""
    os.makedirs(out, exist_ok=True)
    h = cfg["height"]
    F.photo_pose(arm, cfg["pose"])
    V.render(out, f"{cfg['id']}-turn", h, names=["front", "three-quarter", "side", "back", "face", "face-three-quarter", "face-side"], samples=32)
    V.render(out, f"{cfg['id']}-turn", h, names=["front", "three-quarter", "face", "face-three-quarter"], samples=32, modes=("arena",))
    rig = M.Rig(arm, h, mirror=(corner == "blue"))
    table = M.clips(M.STYLES[corner])
    moments = [("Idle", 0.0), ("Idle", 0.25), ("Idle", 0.5), ("StepIn", 0.3), ("StepIn", 0.6), ("StepIn", 0.85), ("Stare", 0.0), ("Stare", M.STYLES[corner]["feint_at"] + 0.03), ("Stare", M.STYLES[corner]["roll_at"] + 0.08)]
    for index, (name, at) in enumerate(moments):
        seconds, pose = table[name]
        rig.apply(pose(at * seconds))
        V.render(out, f"{cfg['id']}-move-{index}-{name}", h, names=[f"viewer-{corner}"], samples=16, size=(450, 800), modes=("arena",), offset=(0, -0.15, 0))
    rig.apply(table["Stare"][1](0.0))
    V.render(out, f"{cfg['id']}-stare", h, names=[f"open-{corner}", f"close-{corner}", f"hands-{corner}"], samples=32, modes=("arena", "neutral"), offset=(0, -M.STEP * h / 1.85, 0))
    F.reset_pose(arm)


def main():
    args = arguments()
    with open(args["fighter"]) as f:
        cfg = json.load(f)
    work = args["work"]
    stage = args["stage"]
    log = lambda text: print(f"[{cfg['id']}] {text}", flush=True)
    arm, body, eyes, pairs = geometry(cfg, args["base"], stage)
    F.photo_pose(arm, cfg["pose"])
    if stage in ("ref", "ref0"):
        reference_views(cfg, work, arm, body)
        return
    tone = textures(cfg, args, arm, body, eyes, pairs, log)
    if stage == "texture":
        V.render(work, cfg["id"] + "-tex", cfg["height"], names=["bust", "face", "face-three-quarter", "face-side", "front", "back"])
        return
    figure = dress(cfg, args, arm, body, eyes, log)
    log(f"{F.strip_leaves(arm, figure)} bones")
    if stage == "kit":
        F.photo_pose(arm, cfg["pose"])
        V.render(work, cfg["id"] + "-kit", cfg["height"], names=["front", "three-quarter", "side", "back", "bust", "face-three-quarter"])
        return
    corner = cfg["corner"]
    if stage == "pose":
        if "thumb" in args:
            M.THUMB[:] = [float(v) for v in args["thumb"].split("/")]
        rig = M.Rig(arm, cfg["height"], mirror=(corner == "blue"))
        table = M.clips(M.STYLES[corner])
        for spec in args.get("poses", "Idle@0,StepIn@0.5,Stare@0").split(","):
            name, at = spec.split("@")
            seconds, pose = table[name]
            rig.apply(pose(float(at) * seconds))
            offset = (0, -M.STEP * cfg["height"] / 1.85 if name == "Stare" else 0, 0)
            V.render(work, f"{cfg['id']}-{name}-{at}{args.get('tag', '')}", cfg["height"], names=args.get("views", f"viewer-{corner},open-{corner},front").split(","), samples=16, size=(450, 800), offset=offset)
        return

    for attribute in list(figure.data.color_attributes):
        figure.data.color_attributes.remove(attribute)
    if args.get("renders"):
        looks(cfg, args["renders"], arm, corner)
    M.bake(arm, cfg["height"], corner, log)
    for obj in list(bpy.data.objects):
        if obj.type in ("LIGHT", "CAMERA"):
            bpy.data.objects.remove(obj)
    blend = os.path.join(work, f"{cfg['id']}.blend")
    bpy.ops.wm.save_as_mainfile(filepath=blend)
    out = args.get("out") or os.path.join(args["repo"], "public", "face-off", "figures", f"{cfg['id']}.glb")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    bpy.ops.export_scene.gltf(
        filepath=out,
        export_format="GLB",
        export_image_format="WEBP",
        export_image_quality=int(args.get("quality", 92)),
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


main()
