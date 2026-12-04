import { expect, it } from "vitest";
import { formaModelingInstruction } from "../src/forma-modeling.js";

it("adds a source-only 3D contract without claiming a local build or changing ordinary chat", () => {
  expect(formaModelingInstruction("Напиши письмо клиенту")).toBe("");
  for (const task of ["Создай 3D модель", "Трёхмерная деталь", "Измени model.forma"]) {
    const instruction = formaModelingInstruction(task);
    expect(instruction).toContain("model.forma");
    expect(instruction).toContain("without its actual receipt");
    expect(instruction).toContain("Keep the current JSON/file contract");
    expect(instruction).toContain('bevel("all", 0.1)');
  }
});
