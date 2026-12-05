"use client";
import { useEffect, useRef, useState } from "react";
import type { Mesh } from "three";
import styles from "./forma.module.css";
export default function FormaView({
  data,
  fallback
}: {
  data: string;
  fallback?: string | undefined;
}) {
  const host = useRef<HTMLDivElement>(null);
  const [error, setError] = useState(false);
  const [visible, setVisible] = useState(false);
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
      const model = await new GLTFLoader().parseAsync(bytes.buffer, "");
      const disposeModel = () =>
        model.scene.traverse((object) => {
          const mesh = object as Mesh;
          mesh.geometry?.dispose();
          if (mesh.material)
            for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material])
              material.dispose();
        });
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
      setReady(true);
      cleanup = () => {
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
  }, [data, visible]);
  return (
    <div
      className={styles.viewer}
      ref={host}
      role="img"
      aria-label="Интерактивный просмотр 3D-модели"
    >
      {(error || !visible || !ready) && fallback && (
        <img src={"data:image/png;base64," + fallback} alt="Четыре вида построенной модели" />
      )}
      <p>
        {error
          ? "Показан сохранённый просмотр модели."
          : "Поверните модель мышью или жестом; колесо меняет масштаб."}
      </p>
    </div>
  );
}
