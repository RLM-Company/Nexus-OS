import type { GamePackage } from "@cosmora/contracts/game-package";
import { strToU8, zipSync } from "fflate";

const project = `config_version=5
[application]
config/name="Kosmora Quiz"
run/main_scene="res://quiz.tscn"
[display]
window/size/viewport_width=640
window/size/viewport_height=480
window/stretch/mode="canvas_items"
[rendering]
renderer/rendering_method="gl_compatibility"
`;

const scene = `[gd_scene load_steps=2 format=3]

[ext_resource type="Script" path="res://quiz.gd" id="1_quiz"]

[node name="Quiz" type="VBoxContainer"]
offset_left = 28.0
offset_top = 28.0
offset_right = 612.0
offset_bottom = 452.0
theme_override_constants/separation = 12
script = ExtResource("1_quiz")
`;

const script = `extends VBoxContainer

var questions: Array
var question_index: int = 0
var score: int = 0

func _ready() -> void:
    var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string("res://quiz.json"))
    if not parsed is Dictionary or not parsed.get("questions") is Array:
        push_error("QUIZ_DATA_INVALID: quiz.json")
        get_tree().quit(2)
        return
    questions = parsed["questions"]
    for row in questions:
        if not row is Dictionary or not row.get("prompt") is String or not row.get("choices") is Array:
            push_error("QUIZ_QUESTION_INVALID: quiz.json")
            get_tree().quit(2)
            return
        var answer: Variant = row.get("answer_index")
        if not (answer is float or answer is int) or answer != int(answer) or answer < 0 or answer >= row["choices"].size():
            push_error("QUIZ_ANSWER_OUT_OF_RANGE: quiz.json")
            get_tree().quit(2)
            return
    if questions.is_empty():
        push_error("QUIZ_EMPTY: quiz.json")
        get_tree().quit(2)
        return
    get_window().title = String(parsed.get("title", "Kosmora Quiz"))
    if "--studio-smoke" in OS.get_cmdline_user_args():
        smoke()
    else:
        render_question()

func render_question() -> void:
    for child in get_children():
        remove_child(child)
        child.queue_free()
    var prompt := Label.new()
    prompt.autowrap_mode = TextServer.AUTOWRAP_WORD_SMART
    add_child(prompt)
    if question_index == questions.size():
        prompt.text = "Результат: %s / %s" % [score, questions.size()]
        var restart := Button.new()
        restart.text = "Играть снова"
        restart.pressed.connect(reset_game)
        add_child(restart)
        return
    var row: Dictionary = questions[question_index]
    prompt.text = "%s. %s" % [question_index + 1, row["prompt"]]
    for index in row["choices"].size():
        var answer := Button.new()
        answer.text = String(row["choices"][index])
        answer.pressed.connect(play_answer.bind(index))
        add_child(answer)

func play_answer(index: int) -> void:
    if advance(index):
        render_question()

func advance(index: int) -> bool:
    if question_index >= questions.size():
        return false
    if index == int(questions[question_index]["answer_index"]):
        score += 1
    question_index += 1
    return true

func reset_game() -> void:
    question_index = 0
    score = 0
    render_question()

func smoke() -> void:
    render_question()
    while question_index < questions.size():
        play_answer(int(questions[question_index]["answer_index"]))
    if score != questions.size():
        push_error("QUIZ_SMOKE_FAILED")
        get_tree().quit(2)
        return
    print("QUIZ_OK answers=%d score=%d" % [question_index, score])
    get_tree().quit()
`;

const preset = `[preset.0]
name="Linux"
platform="Linux"
runnable=true
dedicated_server=false
export_filter="all_resources"
include_filter="*.json"
exclude_filter=""
export_path="kosmora-quiz.pck"
[preset.0.options]
`;

/** Export an existing quiz definition. All author content stays in an inert data file. */
export function createGodotQuizArchive(game: Extract<GamePackage, { genre: "quiz" }>): Uint8Array {
  return zipSync({
    "project.godot": strToU8(project),
    "quiz.tscn": strToU8(scene),
    "quiz.gd": strToU8(script),
    "quiz.json": strToU8(JSON.stringify(game, null, 2) + "\n"),
    "export_presets.cfg": strToU8(preset),
    "README.txt": strToU8(
      "Распакуйте ZIP и откройте project.godot в Godot 4. F5 запускает игру.\n" +
        "Вопросы и ответы редактируются в quiz.json, сцена и логика — в quiz.tscn и quiz.gd.\n" +
        "Локальная диагностика: godot --headless --path . -- --studio-smoke\n" +
        "Пакет ресурсов: godot --headless --path . --export-pack Linux kosmora-quiz.pck\n" +
        "Для исполняемой сборки используйте редактор Godot и шаблоны экспорта выбранной платформы.\n"
    )
  });
}
