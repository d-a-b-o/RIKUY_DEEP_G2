import { describe, expect, it } from "vitest";
import { batchSchema, fieldErrors, moldSchema, partSchema, shiftSchema, shiftsOverlap, toTime } from "@/lib/catalogs/schema";
import { shiftWindow } from "@/lib/reports/shift-report";
import { findActiveShift, isShiftActiveAt, localMinuteOfDay } from "./rules";

/**
 * PT2 · RIKDP-257 · Turno activo (incluye cruce de medianoche) y catálogos.
 * Complementa rules.test.ts y catalogs.test.ts con los bordes que faltaban.
 */

const shift = (id: string, start: string, end: string) => ({ id, startTime: toTime(start), endTime: toTime(end) });
const LIMA = "America/Lima";
/** Instante de Lima (UTC−5, sin horario de verano) a partir de "AAAA-MM-DD HH:MM". */
const lima = (value: string) => new Date(`${value.replace(" ", "T")}:00-05:00`);

describe("turno activo en los bordes del día (RIKDP-257)", () => {
  const morning = shift("m", "06:00", "14:00");
  const afternoon = shift("t", "14:00", "22:00");
  const night = shift("n", "22:00", "06:00");
  const shifts = [morning, afternoon, night];

  it.each([
    ["2026-11-28 05:59", "n"],
    ["2026-11-28 06:00", "m"],
    ["2026-11-28 13:59", "m"],
    ["2026-11-28 14:00", "t"],
    ["2026-11-28 21:59", "t"],
    ["2026-11-28 22:00", "n"],
    ["2026-11-28 23:59", "n"],
    ["2026-11-29 00:00", "n"],
  ])("a las %s está activo el turno %s", (instant, expected) => {
    expect(findActiveShift(shifts, lima(instant), LIMA)?.id).toBe(expected);
  });

  it("cada minuto del día cae exactamente en un turno cuando los tres cubren 24 h", () => {
    for (let minute = 0; minute < 1440; minute += 1) {
      expect(shifts.filter((s) => isShiftActiveAt(s, minute))).toHaveLength(1);
    }
  });

  it("un turno que termina a medianoche (16:00–00:00) incluye las 23:59 y no las 00:00", () => {
    const late = shift("l", "16:00", "00:00");
    expect(isShiftActiveAt(late, 23 * 60 + 59)).toBe(true);
    expect(isShiftActiveAt(late, 0)).toBe(false);
    expect(isShiftActiveAt(late, 15 * 60 + 59)).toBe(false);
  });

  it("un turno que empieza a medianoche (00:00–08:00) incluye las 00:00", () => {
    const early = shift("e", "00:00", "08:00");
    expect(isShiftActiveAt(early, 0)).toBe(true);
    expect(isShiftActiveAt(early, 8 * 60)).toBe(false);
  });

  it("el cambio de día en UTC no adelanta el turno: 04:59 UTC sigue siendo la noche anterior en Lima", () => {
    const instant = new Date("2026-11-29T04:59:00Z");
    expect(localMinuteOfDay(instant, LIMA)).toBe(23 * 60 + 59);
    expect(findActiveShift(shifts, instant, LIMA)?.id).toBe("n");
  });

  it("respeta la zona de cada empresa", () => {
    const instant = new Date("2026-11-28T12:00:00Z");
    expect(findActiveShift(shifts, instant, LIMA)?.id).toBe("m"); // 07:00 en Lima
    expect(findActiveShift(shifts, instant, "Asia/Tokyo")?.id).toBe("t"); // 21:00 en Tokio
  });

  it("sin turnos no hay turno activo", () => {
    expect(findActiveShift([], lima("2026-11-28 10:00"), LIMA)).toBeNull();
  });
});

describe("ventana del turno para reportes (RIKDP-257)", () => {
  it("16:00–00:00 cruza la medianoche y termina al inicio del día siguiente", () => {
    const window = shiftWindow("2026-11-28", toTime("16:00"), toTime("00:00"), LIMA);
    expect(window.crossesMidnight).toBe(true);
    expect(window.from.toISOString()).toBe("2026-11-28T21:00:00.000Z");
    expect(window.to.toISOString()).toBe("2026-11-29T05:00:00.000Z");
  });

  it("la noche del 31 de diciembre termina el 1 de enero", () => {
    const window = shiftWindow("2026-12-31", toTime("22:00"), toTime("06:00"), LIMA);
    expect(window.to.toISOString()).toBe("2027-01-01T11:00:00.000Z");
  });
});

describe("validación de catálogos (RIKDP-257)", () => {
  it("la pieza guarda la descripción vacía como null y limita el nombre", () => {
    expect(partSchema.parse({ code: "imp-1", name: "  Impulsor  ", description: "   " })).toEqual({
      code: "IMP-1",
      name: "Impulsor",
      description: null,
    });
    expect(partSchema.safeParse({ code: "IMP-1", name: "I" }).success).toBe(false);
    expect(partSchema.safeParse({ code: "X".repeat(33), name: "Impulsor" }).success).toBe(false);
  });

  it("el molde convierte las cavidades del formulario a número entero entre 1 y 64", () => {
    const partId = "8a7f0d2e-3b9c-4c1a-9f6e-2d4b5a6c7e8f";
    expect(moldSchema.parse({ partId, code: "m-01", cavities: "4" })).toEqual({ partId, code: "M-01", cavities: 4 });
    expect(moldSchema.safeParse({ partId, code: "M-01", cavities: "0" }).success).toBe(false);
    expect(moldSchema.safeParse({ partId, code: "M-01", cavities: "65" }).success).toBe(false);
    expect(moldSchema.safeParse({ partId, code: "M-01", cavities: "2.5" }).success).toBe(false);
    expect(moldSchema.safeParse({ partId: "no-es-uuid", code: "M-01", cavities: 1 }).success).toBe(false);
  });

  it("el código del lote admite hasta 40 caracteres", () => {
    const moldId = "8a7f0d2e-3b9c-4c1a-9f6e-2d4b5a6c7e8f";
    expect(batchSchema.parse({ moldId, code: "l-2026/11.a" }).code).toBe("L-2026/11.A");
    expect(batchSchema.safeParse({ moldId, code: "L".repeat(41) }).success).toBe(false);
  });

  it("el turno necesita nombre y horas HH:MM", () => {
    expect(shiftSchema.safeParse({ name: "   ", startTime: "06:00", endTime: "14:00" }).success).toBe(false);
    expect(shiftSchema.safeParse({ name: "Mañana", startTime: "6:00", endTime: "14:00" }).success).toBe(false);
    expect(shiftSchema.safeParse({ name: "Mañana", startTime: "06:60", endTime: "14:00" }).success).toBe(false);
  });

  it("fieldErrors devuelve el primer mensaje de cada campo", () => {
    const result = shiftSchema.safeParse({ name: "", startTime: "08:00", endTime: "08:00" });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(fieldErrors(result.error)).toEqual({
        name: "Escribe el nombre del turno",
        endTime: "El turno debe durar algo: la hora de fin no puede ser igual a la de inicio",
      });
    }
  });

  it("toTime da la columna TIME que entrega Prisma", () => {
    expect(toTime("22:30").toISOString()).toBe("1970-01-01T22:30:00.000Z");
  });

  it("un turno de 16:00–00:00 y otro de 00:00–08:00 son contiguos, no se superponen", () => {
    expect(shiftsOverlap({ startTime: "16:00", endTime: "00:00" }, { startTime: "00:00", endTime: "08:00" })).toBe(false);
  });
});
