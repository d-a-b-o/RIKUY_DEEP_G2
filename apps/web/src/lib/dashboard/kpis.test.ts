import { describe, expect, it, vi } from "vitest";
import { kpisOf } from "@/lib/reports/shift-report";
import { DEFAULT_STATION_CONFIG } from "@/lib/station/config";
import { StationEngine, type ModelResult } from "@/lib/station/engine";
import { createMemoryQueue } from "@/lib/station/queue";
import { DEFAULT_RANGE_DAYS, MAX_RANGE_DAYS, parseDashboardFilters, resolveRange } from "./service";

/**
 * PT2 · RIKDP-259 · KPIs del dashboard y resumen de lote.
 * Los KPI del dashboard (HU37) y del reporte de turno (HU38) salen de kpisOf;
 * el resumen del lote en la estación son los contadores del StationEngine.
 */

describe("kpisOf (RIKDP-259)", () => {
  it("inspeccionadas = OK + defectuosas y el porcentaje es la proporción de defectuosas", () => {
    expect(kpisOf(97, 3, 1)).toEqual({ inspected: 100, ok: 97, defective: 3, defectRate: 0.03, corrected: 1 });
  });

  it.each([
    [0, 0, 0],
    [10, 0, 0],
    [0, 10, 1],
    [1, 2, 2 / 3],
  ])("%i OK y %i defectuosas dan %f de defectos", (ok, defective, rate) => {
    expect(kpisOf(ok, defective, 0).defectRate).toBeCloseTo(rate, 12);
  });

  it("las correcciones no cambian el total inspeccionado", () => {
    const before = kpisOf(50, 5, 0);
    const after = kpisOf(50, 5, 4);
    expect(after.inspected).toBe(before.inspected);
    expect(after.defectRate).toBe(before.defectRate);
    expect(after.corrected).toBe(4);
  });

  it("sumar los KPI por turno da el KPI del período", () => {
    const shifts = [kpisOf(300, 9, 1), kpisOf(280, 12, 0), kpisOf(150, 3, 2)];
    const total = kpisOf(
      shifts.reduce((s, k) => s + k.ok, 0),
      shifts.reduce((s, k) => s + k.defective, 0),
      shifts.reduce((s, k) => s + k.corrected, 0),
    );
    expect(total).toEqual({ inspected: 754, ok: 730, defective: 24, defectRate: 24 / 754, corrected: 3 });
  });
});

describe("rango y filtros del dashboard (RIKDP-259)", () => {
  it("un rango de exactamente 92 días no se recorta; uno de 93 sí", () => {
    expect(resolveRange(parseDashboardFilters({ desde: "2026-01-01", hasta: "2026-04-02" }), "2026-11-28")).toEqual({
      from: "2026-01-01",
      to: "2026-04-02",
      clipped: false,
    });
    expect(resolveRange(parseDashboardFilters({ desde: "2026-01-01", hasta: "2026-04-03" }), "2026-11-28")).toEqual({
      from: "2026-01-02",
      to: "2026-04-03",
      clipped: true,
    });
    expect(MAX_RANGE_DAYS).toBe(92);
  });

  it("un solo día es un rango válido", () => {
    expect(resolveRange(parseDashboardFilters({ desde: "2026-11-28", hasta: "2026-11-28" }), "2026-11-28")).toEqual({
      from: "2026-11-28",
      to: "2026-11-28",
      clipped: false,
    });
  });

  it("solo con 'hasta', el rango son los 7 días que terminan ese día, cruzando de año", () => {
    expect(resolveRange(parseDashboardFilters({ hasta: "2026-01-03" }), "2026-11-28")).toEqual({ from: "2025-12-28", to: "2026-01-03", clipped: false });
    expect(DEFAULT_RANGE_DAYS).toBe(7);
  });

  it("toma el primer valor de un parámetro repetido y descarta lo que no es UUID ni fecha", () => {
    const id = "8a7f0d2e-3b9c-4c1a-9f6e-2d4b5a6c7e8f";
    expect(
      parseDashboardFilters({ desde: ["2026-11-01", "2026-10-01"], hasta: "28/11/2026", turno: id, molde: "1 OR 1=1", lote: [] }),
    ).toEqual({ desde: "2026-11-01", hasta: undefined, turno: id, estacion: undefined, pieza: undefined, molde: undefined, lote: undefined });
  });
});

describe("resumen del lote en la estación (RIKDP-259)", () => {
  const SIZE = 64 * 64;
  const empty = () => new Uint8Array(SIZE).fill(40);
  const still = () => {
    const frame = empty();
    for (let y = 16; y < 48; y += 1) for (let x = 16; x < 48; x += 1) frame[y * 64 + x] = 220;
    return frame;
  };

  function station(verdicts: ("OK" | "DEFECTIVE")[], lastPieceNumber = 0) {
    let n = 0;
    const queue = createMemoryQueue();
    const engine = new StationEngine({
      config: { ...DEFAULT_STATION_CONFIG },
      context: { batchId: "lote-7", modelVersion: "1.0.0", threshold: 0.24 },
      background: empty(),
      queue,
      classify: vi.fn(async (): Promise<ModelResult> => ({
        verdict: verdicts[n++ % verdicts.length],
        confidence: 0.9,
        inferenceMs: 120,
        photo: async () => new Blob([new Uint8Array([1])]),
      })),
      newId: () => crypto.randomUUID(),
      now: () => new Date("2026-11-28T15:00:00Z"),
      lastPieceNumber,
    });
    let t = 0;
    const pieces = async (count: number, gapMs = 100) => {
      const out = [];
      for (let i = 0; i < count; i += 1) {
        for (const frame of [still(), still(), still(), still(), empty(), empty(), empty(), empty()]) {
          const piece = await engine.processFrame(frame, (t += gapMs));
          if (piece) out.push(piece);
        }
      }
      return out;
    };
    return { engine, queue, pieces };
  }

  it("cuenta OK y defectuosas del lote y el total es su suma", async () => {
    const { engine, pieces } = station(["OK", "OK", "DEFECTIVE", "OK"]);
    expect(await pieces(8)).toHaveLength(8);
    expect(engine.counters).toEqual({ total: 8, ok: 6, defective: 2 });
    const summary = kpisOf(engine.counters.ok, engine.counters.defective, 0);
    expect(summary.inspected).toBe(engine.counters.total);
    expect(summary.defectRate).toBe(0.25);
  });

  it("la numeración de piezas continúa desde la última del lote", async () => {
    const { queue, pieces } = station(["OK"], 120);
    const numbers = (await pieces(3)).map((p) => p.pieceNumber);
    expect(numbers).toEqual([121, 122, 123]);
    expect((await queue.peek(10)).every((item) => item.batchId === "lote-7")).toBe(true);
    expect(await queue.maxPieceNumber("lote-7")).toBe(123);
  });

  it("el ritmo de la línea solo guarda las inspecciones del último minuto", async () => {
    const { engine, pieces } = station(["OK"]);
    await pieces(5, 3_000); // una pieza cada 24 s
    expect(engine.recent.length).toBeLessThan(5);
    expect(engine.recent.at(-1)! - engine.recent[0]).toBeLessThanOrEqual(60_000);
    expect(engine.counters.total).toBe(5);
  });
});
