import { parseGameProjectV2, worldGridReachable } from "@cosmora/contracts/game-project-v2";
import { strToU8, zipSync } from "fflate";

const project = `config_version=5
[application]
config/name="Kosmora Flight"
run/main_scene="res://world.tscn"
[display]
window/size/viewport_width=1152
window/size/viewport_height=720
window/stretch/mode="canvas_items"
window/stretch/aspect="keep"
[rendering]
renderer/rendering_method="gl_compatibility"
environment/defaults/default_clear_color=Color(0.018, 0.036, 0.09, 1)
`;
const scene = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://world.gd" id="1"]

[node name="Flight" type="Node3D"]
script = ExtResource("1")
`;
const script = `extends Node3D

var world: Dictionary
var drone := CharacterBody3D.new()
var hull := Node3D.new()
var beacon := Node3D.new()
var hud := Label.new()
var timer := 0.0
var finished := false
var paused := false
var save_path: String
var last_save := 0.0
var smoke := false
var save_failed := false

func mesh(parent: Node3D, shape: PrimitiveMesh, pos: Vector3, color: Color, glow := false) -> MeshInstance3D:
    var item := MeshInstance3D.new()
    var material := StandardMaterial3D.new()
    material.albedo_color = color
    material.roughness = 0.56
    material.emission_enabled = glow
    material.emission = color
    item.material_override = material
    item.mesh = shape
    item.position = pos
    parent.add_child(item)
    return item

func box(parent: Node3D, size: Vector3, pos: Vector3, color: Color, glow := false) -> void:
    var shape := BoxMesh.new()
    shape.size = size
    mesh(parent, shape, pos, color, glow)

func collider(body: CollisionObject3D, size: Vector3) -> void:
    var shape := BoxShape3D.new()
    shape.size = size
    var collision := CollisionShape3D.new()
    collision.shape = shape
    body.add_child(collision)

func ring(parent: Node3D, radius: float, y: float, color: Color) -> MeshInstance3D:
    var shape := TorusMesh.new()
    shape.inner_radius = radius - 0.025
    shape.outer_radius = radius + 0.025
    return mesh(parent, shape, Vector3.UP * y, color, true)

func build_scene() -> void:
    var camera := Camera3D.new()
    camera.projection = Camera3D.PROJECTION_ORTHOGONAL
    camera.size = 21.5
    add_child(camera)
    camera.position = Vector3(0, 36, 16)
    camera.look_at(Vector3.ZERO)
    camera.current = true
    var sun := DirectionalLight3D.new()
    sun.rotation_degrees = Vector3(-56, -28, 0)
    sun.shadow_enabled = true
    sun.light_energy = 1.65
    add_child(sun)
    var fill := DirectionalLight3D.new()
    fill.rotation_degrees = Vector3(-28, 130, 0)
    fill.light_color = Color("#a5caff")
    fill.light_energy = 0.85
    add_child(fill)
    var base := Color(world.floor)
    box(self, Vector3(19, 0.35, 19), Vector3(0,-0.18,0), base)
    for i in range(-9, 10):
        box(self, Vector3(0.015,0.008,19), Vector3(i,0,0), base.lightened(0.13))
        box(self, Vector3(19,0.008,0.015), Vector3(0,0,i), base.lightened(0.13))
    for sign_value in [-1, 1]:
        box(self, Vector3(0.05,0.06,19), Vector3(sign_value*9.5,0,0), Color("#64d3ff"), true)
        box(self, Vector3(19,0.06,0.05), Vector3(0,0,sign_value*9.5), Color("#64d3ff"), true)
    for o in world.obstacles:
        var wall := StaticBody3D.new()
        wall.position = Vector3(o.x, o.height/2, o.z)
        var size := Vector3(o.width, o.height, o.depth)
        add_child(wall)
        collider(wall, size)
        box(wall, size, Vector3.ZERO, Color(o.color))
        box(wall, Vector3(o.width-0.09,0.025,o.depth-0.09), Vector3.UP*o.height/2, Color(o.color).lightened(0.14))
    add_child(drone)
    collider(drone, Vector3(0.64,0.64,0.64))
    drone.motion_mode = CharacterBody3D.MOTION_MODE_FLOATING
    drone.add_child(hull)
    box(hull, Vector3(0.4,0.25,0.6), Vector3.ZERO, Color("#ff9d26"))
    box(hull, Vector3(0.32,0.14,0.27), Vector3(0,0.17,-0.06), Color("#c2faff"), true)
    for side in [-1,1]:
        box(hull, Vector3(0.12,0.16,0.42), Vector3(side*0.25,0,0.07), Color("#ffce64"), true)
        box(hull, Vector3(0.09,0.09,0.12), Vector3(side*0.25,0,0.30), Color("#81ebff"), true)
    add_child(beacon)
    beacon.position = Vector3(world.goal.x,0,world.goal.z)
    ring(beacon,0.58,0.06,Color("#42ffb2"))
    ring(beacon,0.38,0.44,Color("#42ffb2")).rotation.x = 0.52
    var gem := PrismMesh.new()
    gem.size = Vector3(0.34,0.62,0.34)
    mesh(beacon,gem,Vector3.UP*0.58,Color("#c1ffb1"),true)
    var ui := CanvasLayer.new()
    add_child(ui)
    hud.position = Vector2(26,22)
    hud.add_theme_font_size_override("font_size",19)
    hud.add_theme_color_override("font_color",Color("#cfedff"))
    ui.add_child(hud)

func restart() -> void:
    drone.position = Vector3(world.player.x,0.36,world.player.z)
    timer = 0.0
    last_save = 0.0
    finished = false
    paused = false

func free_point(x: float, z: float) -> bool:
    if not is_finite(x) or not is_finite(z) or absf(x)>9.18 or absf(z)>9.18:
        return false
    for o in world.obstacles:
        if absf(x-o.x)<o.width/2+0.32 and absf(z-o.z)<o.depth/2+0.32:
            return false
    return true

func save_progress() -> void:
    if smoke:
        return
    var file := FileAccess.open(save_path+".tmp",FileAccess.WRITE)
    if not file:
        save_failed = true
        return
    file.store_string(JSON.stringify([drone.position.x,drone.position.z,timer,finished]))
    file.close()
    save_failed = DirAccess.rename_absolute(save_path+".tmp",save_path) != OK
    last_save = timer

func _ready() -> void:
    smoke = "--studio-smoke" in OS.get_cmdline_user_args()
    var source := FileAccess.get_file_as_string("res://world.json")
    var data: Variant = JSON.parse_string(source)
    if not data is Dictionary or not data.get("world") is Dictionary:
        push_error("WORLD_INVALID")
        get_tree().quit(2)
        return
    world = data.world
    get_window().title = String(data.title)
    save_path = "user://flight-" + source.sha256_text() + ".json"
    build_scene()
    restart()
    if not smoke and FileAccess.file_exists(save_path):
        var saved: Variant = JSON.parse_string(FileAccess.get_file_as_string(save_path))
        if saved is Array and saved.size()==4 and saved[0] is float and saved[1] is float and saved[2] is float and saved[3] == false:
            if free_point(saved[0], saved[1]) and saved[2]>=0 and is_finite(saved[2]):
                drone.position = Vector3(saved[0],0.36,saved[1])
                timer = saved[2]

func _unhandled_key_input(event: InputEvent) -> void:
    if event.is_pressed() and not event.is_echo():
        if event.keycode == KEY_R:
            restart()
            save_progress()
        if event.keycode == KEY_ESCAPE and not finished:
            paused = not paused
            save_progress()

func fly(direction: Vector2, delta: float) -> void:
    var shift := direction.limit_length() * float(world.speed) * minf(delta,0.05)
    if not shift.is_zero_approx():
        hull.rotation.y = atan2(-direction.x,-direction.y)
        drone.move_and_collide(Vector3(shift.x,0,0))
        drone.move_and_collide(Vector3(0,0,shift.y))
        drone.position.x = clampf(drone.position.x,-9.18,9.18)
        drone.position.z = clampf(drone.position.z,-9.18,9.18)

func _physics_process(delta: float) -> void:
    if world.is_empty():
        return
    if smoke:
        print("WORLD_OK walls=%d speed=%.2f" % [world.obstacles.size(),world.speed])
        get_tree().quit()
        return
    if not finished and not paused:
        timer += delta
        beacon.rotate_y(delta * 1.7)
        hull.position.y = sin(timer*3.2)*0.05
        var dir := Input.get_vector("ui_left","ui_right","ui_up","ui_down")
        dir.x += float(Input.is_physical_key_pressed(KEY_D))-float(Input.is_physical_key_pressed(KEY_A))
        dir.y += float(Input.is_physical_key_pressed(KEY_S))-float(Input.is_physical_key_pressed(KEY_W))
        fly(dir,delta)
        finished = drone.position.distance_to(Vector3(world.goal.x,0.36,world.goal.z)) < 0.65
        if finished or timer-last_save >= 1.0:
            save_progress()
    var state := "Цель достигнута" if finished else ("Пауза" if paused else "К маяку")
    hud.text = "%s\\n%.1f с\\n\\nWASD  /  ↑↓←→\\nEsc   Пауза\\nR      Заново" % [state,timer]
    if save_failed:
        hud.text += "\\nБез сохранения"
`;

const presets = ["Linux", "Windows Desktop"]
  .map(
    (platform, i) => `[preset.${i}]
name="${i ? "Windows" : "Linux"}"
platform="${platform}"
runnable=true
dedicated_server=false
export_filter="all_resources"
include_filter="world.json"
exclude_filter=""
export_path="flight${i ? ".exe" : ".x86_64"}"
[preset.${i}.options]
binary_format/embed_pck=true
`
  )
  .join("\n");

export function createGodotWorldArchive(content: string) {
  const { world, title } = parseGameProjectV2(content);
  if (!world || !worldGridReachable(world)) throw Error("GODOT_WORLD_ROUTE_UNCONFIRMED");
  // Only the checked scene and title cross this boundary. Browser scripts,
  // editor assets and user-entered strings never become executable source.
  return zipSync(
    {
      "project.godot": strToU8(project),
      "world.tscn": strToU8(scene),
      "world.gd": strToU8(script),
      "world.json": strToU8(JSON.stringify({ title, world }, null, 2) + "\n"),
      "export_presets.cfg": strToU8(presets),
      "README.txt": strToU8(
        "Распакуйте ZIP и откройте project.godot в Godot 4. F5 запускает игру.\n" +
          "Долетите до зелёного маяка. WASD или стрелки двигают корабль, Esc ставит игру на паузу, R начинает заново. Прогресс сохраняется для каждой версии мира отдельно.\n" +
          "Экспорт включает мир, позиции, препятствия, цвета и скорость. Браузерные скрипты, отдельные модели и вложения остаются в редакторе Kosmora.\n" +
          "Проверка сцены — godot --headless --path . -- --studio-smoke\n" +
          "Пакет — godot --headless --path . --export-pack Linux flight.pck\n" +
          "Для Windows установите шаблоны экспорта той же версии в редакторе и выполните godot --headless --path . --export-release Windows flight.exe\n"
      )
    },
    { level: 6 }
  );
}
