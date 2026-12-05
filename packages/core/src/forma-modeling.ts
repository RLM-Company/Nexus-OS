/** Source generation is not execution. The desktop returns a separate local receipt. */
export function formaModelingInstruction(task: string): string {
  if (!/(?:\bforma\b|3[дd]|тр[её]хмер|\.forma\b)/iu.test(task)) return "";
  return [
    "3D source support: use Forma-Pipe for requested geometric models. Return a complete model.forma text file when the current response contract uses files; in ordinary Markdown use a fenced forma code block. Keep the current JSON/file contract otherwise unchanged.",
    'Example: body = box(2, 1, 1) | bevel("all", 0.1). Named parts form the scene. A boolean example is base = box(3, 2, 1) | cut(cyl(0.3, 2)). Dimensions default to metres; explicitly discuss requested dimensions.',
    "Forma source is Z-up. Kosmora exports and Games use metres/Y-up: source (x,y,z) becomes (x,z,-y). For width/height/depth (w,h,d), author box(w,d,h). Explicit units(mm/cm/in/ft) are converted on export. Do not mix authoring dimensions with exported-axis measurements.",
    "Only geometry source is prepared here. The user starts the separate local Forma tool to build GLB/OBJ/PNG, inspect and save versions. Do not claim meshing, a render, export, installation or artistic verification happened without its actual receipt. No shell, Python/bpy, load/import/include or external file access. Do not invent unsupported animation/rigging capabilities."
  ].join("\n");
}
