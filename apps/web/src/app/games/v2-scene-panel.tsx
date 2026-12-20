"use client";

import { useMemo, useRef, useState } from "react";
import { parseGameProjectV2 } from "@cosmora/contracts/game-project-v2";
import { applyV2FieldEdit, readV2Editable } from "./game-project-v2-edits";
import { importObjModel } from "./game-model-import";
import { GameWorldEditor } from "./game-world-editor";
import { SiteMediaPicker } from "../sites/site-media-picker";
import { gameAssetFromBytes } from "./game-asset-import";
import { GameSceneLayout } from "./game-scene-layout";
import { FormaWorkbench } from "../forma/forma-workbench";
import styles from "./game-source.module.css";

/** Compact settings form for the right workspace panel of a v2 game project. */
export function V2ScenePanel({
  content,
  disabled,
  modelScope,
  onChange
}: {
  content: string;
  disabled: boolean;
  modelScope?: string | undefined;
  onChange: (value: string) => void;
}) {
  const editable = useMemo(() => readV2Editable(content), [content]);
  const [error, setError] = useState("");
  const [sceneId, setSceneId] = useState("");
  const [assetName, setAssetName] = useState("");
  const [assetData, setAssetData] = useState("");
  const [modelError, setModelError] = useState("");
  const [importing, setImporting] = useState(false);
  const latest = useRef(content);
  latest.current = content;
  if (!editable.ok) return null;
  const { title, launch, scenes, transform, render, modelName, assets } = editable;
  const current = scenes.find((scene) => scene.id === sceneId) ?? scenes[0];
  const apply = (edit: Parameters<typeof applyV2FieldEdit>[1]) => {
    const result = applyV2FieldEdit(content, edit);
    if (!result.ok) {
      setError(`Правка отклонена: ${result.error}`);
      return;
    }
    setError("");
    onChange(result.json);
  };
  return (
    <section className={styles.editor} aria-label="Сцена и механика игры">
      <h3>Сцена и механика</h3>
      <GameWorldEditor content={content} disabled={disabled} onChange={onChange} />
      <button
        type="button"
        disabled={disabled || scenes.length >= 32}
        onClick={() => {
          try {
            const project = parseGameProjectV2(content);
            const id = "scene-" + crypto.randomUUID().slice(0, 12);
            const next = JSON.stringify(
              {
                ...project,
                scenes: [
                  ...project.scenes,
                  { id, title: "Новая сцена", html: "<section><h2>Новая сцена</h2></section>" }
                ]
              },
              null,
              2
            );
            parseGameProjectV2(next);
            onChange(next);
            setSceneId(id);
          } catch {
            setError("Лимит проекта");
          }
        }}
      >
        Добавить сцену
      </button>
      {current && (
        <button
          type="button"
          disabled={disabled}
          onClick={() => {
            if (!window.confirm("Удалить выбранную сцену?")) return;
            const project = parseGameProjectV2(content);
            onChange(
              JSON.stringify(
                { ...project, scenes: project.scenes.filter((s) => s.id !== current.id) },
                null,
                2
              )
            );
          }}
        >
          Удалить сцену
        </button>
      )}
      {modelScope && (
        <FormaWorkbench
          scope={modelScope}
          targetRevision={content}
          disabled={disabled}
          onUseObj={(bytes) => {
            try {
              const model = importObjModel("model.obj", bytes);
              const project = parseGameProjectV2(content);
              const json = JSON.stringify({ ...project, model }, null, 2);
              parseGameProjectV2(json);
              if (new TextEncoder().encode(json).length > 512 * 1024)
                throw Error("MODEL_PROJECT_TOO_LARGE");
              onChange(json);
              setModelError("");
              return true;
            } catch {
              setModelError(
                "Модель не добавлена: для этой сцены нужны OBJ до 128 КиБ и 4096 треугольников. Предыдущая сцена сохранена. GLB можно скачать для игрового движка."
              );
              return false;
            }
          }}
        />
      )}
      <label>
        Название проекта
        <input
          value={title}
          disabled={disabled}
          onChange={(event) => apply({ field: "title", value: event.target.value })}
        />
      </label>
      <label>
        Среда запуска
        <select
          value={launch.runtime}
          disabled={disabled}
          onChange={(event) =>
            apply({
              field: "launch",
              value: {
                runtime: event.target.value as typeof launch.runtime,
                auto_start: launch.auto_start
              }
            })
          }
        >
          <option value="web3d_sandbox">3D-сцена (песочница)</option>
          <option value="canvas2d_worker">Игра на Canvas 2D</option>
        </select>
      </label>
      <label>
        Автозапуск
        <input
          type="checkbox"
          checked={launch.auto_start}
          disabled={disabled}
          onChange={(event) =>
            apply({ field: "launch", value: { ...launch, auto_start: event.target.checked } })
          }
        />
      </label>
      {current && (
        <div>
          <GameSceneLayout
            content={content}
            sceneId={current.id}
            disabled={disabled}
            onChange={onChange}
          />
          <label>
            Сцена
            <select
              value={current.id}
              disabled={disabled}
              onChange={(event) => setSceneId(event.target.value)}
            >
              {scenes.map((scene) => (
                <option key={scene.id} value={scene.id}>
                  {scene.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Заголовок сцены
            <input
              value={current.title}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "scene",
                  id: current.id,
                  value: { title: event.target.value, html: current.html }
                })
              }
            />
          </label>
          <label>
            Разметка сцены
            <textarea
              value={current.html}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "scene",
                  id: current.id,
                  value: { title: current.title, html: event.target.value }
                })
              }
            />
          </label>
        </div>
      )}
      <div>
        <p>Модель OBJ для 3D-сцены</p>
        <label>
          Импортировать модель (.obj)
          <input
            type="file"
            accept=".obj"
            aria-label="Импортировать OBJ-модель"
            disabled={disabled || importing}
            onChange={(event) => {
              const file = event.currentTarget.files?.[0];
              event.currentTarget.value = "";
              if (!file) return;
              setImporting(true);
              setModelError("");
              void (async () => {
                try {
                  if (file.size > 131072) throw Error("MODEL_SIZE_REJECTED");
                  const bytes = new Uint8Array(await file.arrayBuffer());
                  const model = importObjModel(file.name, bytes);
                  const project = parseGameProjectV2(content);
                  const json = JSON.stringify({ ...project, model }, null, 2);
                  parseGameProjectV2(json);
                  setError("");
                  onChange(json);
                } catch (cause) {
                  const reason = cause instanceof Error ? cause.message : "MODEL_REJECTED";
                  setModelError(
                    "Модель отклонена: " +
                      (reason === "MODEL_NAME_REJECTED"
                        ? "нужен файл .obj с простым именем"
                        : reason === "MODEL_SIZE_REJECTED"
                          ? "размер больше 128 КиБ"
                          : reason === "MODEL_ENCODING_REJECTED"
                            ? "не UTF-8 или двоичные данные"
                            : reason === "MODEL_LIMIT_REJECTED"
                              ? "больше 4096 граней"
                              : reason === "MODEL_CONTENT_REJECTED"
                                ? "неподдерживаемая геометрия (нужны v и треугольные f)"
                                : "неизвестная причина")
                  );
                } finally {
                  setImporting(false);
                }
              })();
            }}
          />
        </label>
        {modelError && <p role="alert">{modelError}</p>}
      </div>
      {transform && modelName && (
        <div>
          <p>Модель {modelName}: исходные вершины сохраняются.</p>
          <label>
            Поворот (x,y)
            <input
              value={transform.rotation}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "model_transform",
                  name: modelName,
                  value: { ...transform, rotation: event.target.value }
                })
              }
            />
          </label>
          <label>
            Масштаб
            <input
              value={transform.scale}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "model_transform",
                  name: modelName,
                  value: { ...transform, scale: event.target.value }
                })
              }
            />
          </label>
        </div>
      )}
      {render && modelName && (
        <div>
          <p>Камера, свет и материал — параметры рендера сцены.</p>
          <label>
            Камера (x,y,z,fov)
            <input
              value={render.camera}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "model_render",
                  name: modelName,
                  value: { ...render, camera: event.target.value }
                })
              }
            />
          </label>
          <label>
            Свет (x,y,z,intensity)
            <input
              value={render.light}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "model_render",
                  name: modelName,
                  value: { ...render, light: event.target.value }
                })
              }
            />
          </label>
          <label>
            Цвет материала
            <input
              type="color"
              value={render.color}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "model_render",
                  name: modelName,
                  value: { ...render, color: event.target.value }
                })
              }
            />
          </label>
          <label>
            Каркасный режим
            <input
              type="checkbox"
              checked={render.wireframe}
              disabled={disabled}
              onChange={(event) =>
                apply({
                  field: "model_render",
                  name: modelName,
                  value: { ...render, wireframe: event.target.checked }
                })
              }
            />
          </label>
        </div>
      )}
      <div>
        <p>Связанные ресурсы проекта ({assets.length})</p>
        <label>
          Загрузить ресурс
          <input
            type="file"
            accept=".png,.jpg,.jpeg,.webp,.txt,.md,.wav"
            disabled={disabled || importing}
            onChange={(e) => {
              const file = e.target.files?.[0];
              e.target.value = "";
              if (!file) return;
              if (file.size > 65536) {
                setError("Лимит загрузки 64 КиБ");
                return;
              }
              const before = content;
              setImporting(true);
              void file
                .arrayBuffer()
                .then((buffer) => {
                  if (latest.current !== before) throw Error("Проект изменился");
                  apply({
                    field: "asset_add",
                    value: gameAssetFromBytes(file.name, new Uint8Array(buffer))
                  });
                })
                .catch(() => setError("Ресурс отклонён"))
                .finally(() => setImporting(false));
            }}
          />
        </label>
        <SiteMediaPicker
          content={content}
          disabled={disabled || importing}
          onImport={(resource) => apply({ field: "asset_add", value: resource })}
        />
        {assets.map((asset) => (
          <div key={asset.name} className={styles.assetRow}>
            <span>
              {asset.name} — {asset.media_type}
            </span>
            <button
              type="button"
              disabled={disabled}
              onClick={() => apply({ field: "asset_remove", name: asset.name })}
            >
              Удалить
            </button>
          </div>
        ))}
        <label>
          Имя ресурса (png/jpg/webp/txt/wav)
          <input
            value={assetName}
            disabled={disabled}
            onChange={(event) => setAssetName(event.target.value)}
          />
        </label>
        <label>
          Данные в base64
          <textarea
            value={assetData}
            disabled={disabled}
            onChange={(event) => setAssetData(event.target.value)}
          />
        </label>
        <button
          type="button"
          disabled={disabled || !assetName || !assetData}
          onClick={() => {
            const media_type = assetName.toLowerCase().endsWith(".wav")
              ? "audio/wav"
              : assetName.toLowerCase().endsWith(".txt")
                ? "text/plain"
                : assetName.toLowerCase().endsWith(".jpg")
                  ? "image/jpeg"
                  : assetName.toLowerCase().endsWith(".webp")
                    ? "image/webp"
                    : "image/png";
            apply({
              field: "asset_add",
              value: { name: assetName, media_type, data_base64: assetData }
            });
            setAssetName("");
            setAssetData("");
          }}
        >
          Добавить ресурс
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
