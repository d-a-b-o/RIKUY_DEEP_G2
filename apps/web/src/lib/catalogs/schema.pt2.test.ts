import { describe, expect, it } from "vitest";
import { batchSchema, fieldErrors, moldSchema, partSchema, shiftSchema, shiftsOverlap, toTime } from "./schema";
const id = "5fdd3300-4e65-4b7e-a478-62514de1d101";
describe("PT2 · validación de catálogos sin base de datos", () => {
  it("normaliza piezas y descripciones vacías", () => {
    expect(partSchema.parse({ code: " ab-1 ", name: " Pieza ", description: "  " })).toEqual({ code: "AB-1", name: "Pieza", description: null });
    expect(partSchema.parse({ code: "A", name: "AB", description: " texto " }).description).toBe("texto");
  });
  it.each(["", " ", "_A", "<script>", "A@B", "A".repeat(33)])("rechaza código de pieza %j", code => {
    expect(partSchema.safeParse({ code, name: "Pieza" }).success).toBe(false);
  });
  it("valida límites de texto sin truncar silenciosamente", () => {
    expect(partSchema.safeParse({ code: "A".repeat(32), name: "N".repeat(100), description: "D".repeat(300) }).success).toBe(true);
    for (const fields of [{ name: "x" }, { name: "x".repeat(101) }, { description: "x".repeat(301) }]) {
      expect(partSchema.safeParse({ code: "A", name: "Pieza", ...fields }).success).toBe(false);
    }
  });
  it.each([0, -1, 1.5, 65, "abc", ""])("rechaza cavidades %j", cavities => {
    expect(moldSchema.safeParse({ partId: id, code: "M-1", cavities }).success).toBe(false);
  });
  it.each([1, 64, "2"])("acepta cavidades %j y normaliza el molde", cavities => {
    expect(moldSchema.parse({ partId: id, code: " m/1 ", cavities })).toMatchObject({ code: "M/1", cavities: Number(cavities) });
  });
  it("exige las referencias UUID y el límite específico de lote", () => {
    expect(moldSchema.safeParse({ partId: "otra", code: "M", cavities: 1 }).success).toBe(false);
    expect(batchSchema.safeParse({ moldId: "otra", code: "L" }).success).toBe(false);
    expect(batchSchema.parse({ moldId: id, code: "l".repeat(40) }).code).toBe("L".repeat(40));
    expect(batchSchema.safeParse({ moldId: id, code: "L".repeat(41) }).success).toBe(false);
  });
  it.each(["24:00", "23:60", "6:00", "06:0", "-1:00", "", " 06:00"])("rechaza hora %j", startTime => {
    expect(shiftSchema.safeParse({ name: "Turno", startTime, endTime: "14:00" }).success).toBe(false);
  });
  it("asigna errores de duración al campo fin y convierte TIME sin zona del servidor", () => {
    const result = shiftSchema.safeParse({ name: "Noche", startTime: "22:00", endTime: "22:00" });
    expect(result.success).toBe(false);
    if (!result.success) expect(fieldErrors(result.error)).toHaveProperty("endTime");
    expect(toTime("00:00").toISOString()).toBe("1970-01-01T00:00:00.000Z");
    expect(toTime("23:59").toISOString()).toBe("1970-01-01T23:59:00.000Z");
  });
  it("solapamientos simétricos contra un oráculo de minutos, incluidos extremos contiguos", () => {
    const windows = [["00:00", "06:00"], ["06:00", "14:00"], ["22:00", "06:00"], ["23:59", "00:01"], ["18:00", "00:00"], ["04:00", "05:00"]];
    const minutes = (s: string) => Number(s.slice(0, 2)) * 60 + Number(s.slice(3));
    const covered = (s: string, e: string) => new Set(Array.from({ length: (minutes(e) - minutes(s) + 1440) % 1440 }, (_, i) => (minutes(s) + i) % 1440));
    for (const [s, e] of windows) for (const [s2, e2] of windows) {
      const a = { startTime: s, endTime: e }, b = { startTime: s2, endTime: e2 };
      const other = covered(s2, e2);
      const expected = [...covered(s, e)].some(m => other.has(m));
      expect(shiftsOverlap(a, b)).toBe(expected);
      expect(shiftsOverlap(b, a)).toBe(expected);
    }
  });
});
