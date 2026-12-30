"use client";
import { useEffect, useId, useRef, useState } from "react";
import type { Mesh, Texture } from "three";
import styles from "./forma.module.css";
export default function FormaView({
  data,
  fallback,
  playback = false
}: {
  playback?: boolean;
  data: string;
  fallback?: string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const hintId = useId();
  const [error, setError] = useState(false);
  const [visible, setVisible] = useState(false);
  const [playing, setPlaying] = useState(false);
  const [clips, setClips] = useState(false);
  const animate = useRef<((enabled: boolean) => void) | null>(null);
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const element = host.current;
    if (!element) return;
    const observer = new IntersectionObserver(
      ([entry]) => setVisible(entry?.isIntersecting === true),
      { rootMargin: "80px" }
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);
  useEffect(() => {
    if (!visible) return;
    setPlaying(false);
    setClips(false);
    setError(false);
    setReady(false);
    let disposed = false;
    let cleanup = () => {};
    void (async () => {
      const [THREE, { GLTFLoader }, { OrbitControls }] = await Promise.all([
        import("three"),
        import("three/examples/jsm/loaders/GLTFLoader.js"),
        import("three/examples/jsm/controls/OrbitControls.js")
      ]);
      if (disposed || !host.current) return;
      const bytes = Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
      const view = new DataView(bytes.buffer);
      if (
        bytes.length > 8000000 ||
        view.getUint32(0, true) !== 0x46546c67 ||
        view.getUint32(8, true) !== bytes.length ||
        view.getUint32(16, true) !== 0x4e4f534a
      )
        throw Error("Invalid GLB");
      const jsonLength = view.getUint32(12, true);
      if (jsonLength > bytes.length - 20) throw Error("Invalid GLB JSON");
      const json = JSON.parse(new TextDecoder().decode(bytes.subarray(20, 20 + jsonLength))) as {
        buffers?: { uri?: unknown }[];
        images?: { uri?: unknown }[];
      };
      if ([...(json.buffers ?? []), ...(json.images ?? [])].some((item) => item.uri !== undefined))
        throw Error("External asset rejected");
      const resources = new THREE.LoadingManager();
      resources.setURLModifier((url) => {
        if (!url.startsWith("blob:")) throw Error("External asset rejected");
        return url;
      });
      const model = await new GLTFLoader(resources).parseAsync(bytes.buffer, "");
      const disposeModel = () => {
        const textures = new Set<Texture>();
        model.scene.traverse((object) => {
          const mesh = object as Mesh;
          mesh.geometry?.dispose();
          if (mesh.material)
            for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
              for (const prop of Object.values(material) as unknown[]) {
                if (prop instanceof THREE.Texture) textures.add(prop as Texture);
              }
              material.dispose();
            }
        });
        for (const texture of textures) {
          texture.dispose();
          const source: unknown = texture.image;
          if (typeof ImageBitmap !== "undefined" && source instanceof ImageBitmap) source.close();
        }
      };
      const element = host.current;
      if (disposed || !element) {
        disposeModel();
        return;
      }
      cleanup = disposeModel;
      const renderer = new THREE.WebGLRenderer({ antialias: true, alpha: false });
      cleanup = () => {
        disposeModel();
        renderer.dispose();
        renderer.domElement.remove();
      };
      renderer.setPixelRatio(Math.min(devicePixelRatio, 2));
      renderer.setClearColor(0x18191b);
      const scene = new THREE.Scene();
      scene.add(model.scene);
      scene.add(new THREE.HemisphereLight(0xffffff, 0x555566, 3));
      const light = new THREE.DirectionalLight(0xffffff, 3);
      light.position.set(4, 6, 8);
      scene.add(light);
      const camera = new THREE.PerspectiveCamera(40, 1, 0.001, 10000);
      const bounds = new THREE.Box3().setFromObject(model.scene);
      const center = bounds.getCenter(new THREE.Vector3());
      const size = bounds.getSize(new THREE.Vector3());
      const radius = Math.max(size.x, size.y, size.z, 0.1);
      camera.position.copy(center).add(new THREE.Vector3(radius * 1.8, radius * 1.2, radius * 1.8));
      camera.far = Math.max(100, radius * 50);
      camera.updateProjectionMatrix();
      const controls = new OrbitControls(camera, renderer.domElement);
      controls.target.copy(center);
      controls.enableDamping = false;
      controls.update();
      const render = () => {
        if (!disposed) renderer.render(scene, camera);
      };
      const resize = () => {
        const w = Math.max(element.clientWidth, 1),
          h = Math.max(element.clientHeight, 1);
        renderer.setSize(w, h);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        render();
      };
      const observer = new ResizeObserver(resize);
      observer.observe(element);
      controls.addEventListener("change", render);
      element.appendChild(renderer.domElement);
      resize();

      const clip = playback ? model.animations[0] : undefined;
      const mixer = clip ? new THREE.AnimationMixer(model.scene) : null;
      if (clip && mixer) mixer.clipAction(clip).play();
      setClips(!!clip);
      let frame = 0,
        previous = 0;
      const tick = (time: number) => {
        if (disposed) return;
        const seconds = previous ? Math.min((time - previous) / 1000, 0.1) : 0;
        previous = time;
        if (mixer) mixer.update(seconds);
        else {
          controls.autoRotate = true;
          controls.update(seconds);
          controls.autoRotate = false;
        }
        render();
        frame = requestAnimationFrame(tick);
      };
      animate.current = (enabled) => {
        cancelAnimationFrame(frame);
        previous = 0;
        if (enabled) frame = requestAnimationFrame(tick);
      };
      setReady(true);
      cleanup = () => {
        animate.current = null;
        cancelAnimationFrame(frame);
        mixer?.stopAllAction();
        observer.disconnect();
        controls.dispose();
        disposeModel();
        renderer.dispose();
        renderer.domElement.remove();
      };
    })().catch(() => {
      cleanup();
      if (!disposed) setError(true);
    });
    return () => {
      disposed = true;
      cleanup();
    };
  }, [data, visible, playback]);
  return (
    <>
      <div
        className={styles.viewer}
        ref={host}
        role="img"
        aria-describedby={hintId}
        aria-label="Интерактивный просмотр 3D-модели"
      >
        {(error || !visible || !ready) && fallback && (
          <img src={"data:image/png;base64," + fallback} alt="Четыре вида построенной модели" />
        )}
        <span className={styles.hint} id={hintId}>
          {error
            ? fallback
              ? "Показан сохранённый просмотр модели."
              : "Не удалось отобразить GLB. Проверьте модель и поддержку WebGL."
            : "Поворачивайте модель мышью или жестом. Колесо меняет масштаб."}
        </span>
      </div>
      {playback && visible && ready && !error && (
        <button
          type="button"
          aria-pressed={playing}
          onClick={() => {
            animate.current?.(!playing);
            setPlaying(!playing);
          }}
        >
          {playing ? "Пауза" : clips ? "Воспроизвести анимацию" : "Вращать модель"}
        </button>
      )}
    </>
  );
}
