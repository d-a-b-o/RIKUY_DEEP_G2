import { describe, expect, it, vi } from "vitest";
import { DEFAULT_STATION_CONFIG } from "./config";
import { createDetector, frameDifference, toGrayscale, WARNING_MOTION, type DetectorConfig, type FrameStats } from "./detector";
import { StationEngine, type ModelResult } from "./engine";
import { createMemoryQueue } from "./queue";

/**
 * PT2 · RIKDP-260 · Detección de pieza estable (fotogramas borrosos).
 *
 * Un fotograma borroso es uno con mucha diferencia respecto del anterior
 * (la pieza o la cámara se movió durante la exposición). La regla: solo se
 * infiere sobre una pieza quieta durante `stableFrames` fotogramas seguidos;
 * un fotograma borroso reinicia la cuenta. Complementa detector.test.ts.
 */

const config: DetectorConfig = DEFAULT_STATION_CONFIG; // presence 0.12, motion 0.02, 3 fotogramas, 2000 ms

const frame = (presence: number, motion: number, at: number, change = 0): FrameStats => ({ presence, motion, change, at });
const PIECE = 0.3;
const SHARP = 0.005; // quieta y nítida
const BLUR = 0.08; // borrosa: se movió durante la captura

/** Corre una secuencia: "s" = nítida, "b" = borrosa, "e" = cinta vacía. */
function run(script: string, cfg: DetectorConfig = config) {
  const detector = createDetector(cfg);
  const events: { frame: number; warnings: string[] }[] = [];
  [...script].forEach((ch, i) => {
    const f = ch === "e" ? frame(0.01, SHARP, i * 100) : frame(PIECE, ch === "b" ? BLUR : SHARP, i * 100);
    const event = detector.step(f);
    if (event) events.push({ frame: i, warnings: event.warnings });
  });
  return { events, phase: detector.phase };
}

describe("pieza estable entre fotogramas borrosos (RIKDP-260)", () => {
  it("con una pieza nítida desde que llega, infiere en el tercer fotograma quieto", () => {
    expect(run("esss").events).toEqual([{ frame: 3, warnings: [] }]);
  });

  it("un fotograma borroso reinicia la cuenta: nunca infiere sobre 2 nítidos + 1 borroso", () => {
    expect(run("essbssbss").events).toEqual([]);
  });

  it("después del último borroso hacen falta 3 nítidos seguidos", () => {
    expect(run("ebbbbsbsss").events).toEqual([{ frame: 9, warnings: [] }]);
  });

  it("borrosos intercalados todo el tiempo: se inspecciona al vencer maxWaitMs, con aviso", () => {
    const { events } = run("e" + "sb".repeat(15));
    expect(events).toEqual([{ frame: 21, warnings: [WARNING_MOTION] }]);
  });

  it("el movimiento igual al umbral cuenta como borroso (la comparación es estricta)", () => {
    const detector = createDetector(config);
    detector.step(frame(PIECE, config.motionThreshold, 0));
    for (let i = 1; i <= 5; i += 1) expect(detector.step(frame(PIECE, config.motionThreshold, i * 100))).toBeNull();
    expect(detector.phase).toBe("ARRIVING");
  });

  it("una presencia igual al umbral no es pieza: ruido de la cinta", () => {
    const detector = createDetector(config);
    for (let i = 0; i < 10; i += 1) expect(detector.step(frame(config.presenceThreshold, SHARP, i * 100))).toBeNull();
    expect(detector.phase).toBe("EMPTY");
  });

  it("con stableFrames = 5 una estación más exigente espera 5 nítidos", () => {
    const strict = { ...config, stableFrames: 5 };
    expect(run("essss", strict).events).toEqual([]);
    expect(run("esssss", strict).events).toEqual([{ frame: 5, warnings: [] }]);
  });

  it("fotogramas borrosos de la misma pieza ya inspeccionada no generan otra inspección", () => {
    const { events } = run("esss" + "bsbsssbsss" + "eee");
    expect(events).toHaveLength(1);
  });

  it("si la pieza sale borrosa y entra otra sin vaciar la escena, solo la nueva quieta y distinta se inspecciona", () => {
    const detector = createDetector(config);
    const steps = [
      frame(0.01, SHARP, 0),
      frame(PIECE, SHARP, 100),
      frame(PIECE, SHARP, 200),
      frame(PIECE, SHARP, 300), // inspección 1
      frame(PIECE, BLUR, 400), // sale borrosa
      frame(PIECE, BLUR, 500),
      frame(PIECE, SHARP, 600, 0.4),
      frame(PIECE, SHARP, 700, 0.4),
      frame(PIECE, SHARP, 800, 0.4), // pieza distinta quieta
    ];
    const events = steps.map((f) => detector.step(f)).filter(Boolean);
    expect(events).toHaveLength(2);
  });
});

describe("borroso medido sobre píxeles reales (RIKDP-260)", () => {
  const SIZE = 64;
  const background = () => new Uint8Array(SIZE * SIZE).fill(40);
  /** Pieza con borde nítido; `smear` > 0 simula el arrastre del desenfoque de movimiento. */
  function pieceFrame(offset = 0, smear = 0): Uint8Array {
    const out = background();
    for (let y = 16; y < 48; y += 1) {
      for (let x = 16 + offset - smear; x < 48 + offset + smear; x += 1) {
        const inside = x >= 16 + offset && x < 48 + offset;
        if (x >= 0 && x < SIZE) out[y * SIZE + x] = inside ? 220 : 130;
      }
    }
    return out;
  }

  it("un fotograma con arrastre difiere del anterior más que el umbral de movimiento", () => {
    expect(frameDifference(pieceFrame(), pieceFrame())).toBe(0);
    expect(frameDifference(pieceFrame(4, 6), pieceFrame())).toBeGreaterThan(DEFAULT_STATION_CONFIG.motionThreshold);
  });

  it("toGrayscale de un RGBA uniforme da un gris uniforme", () => {
    const rgba = new Uint8ClampedArray(4 * 4 * 4).fill(200);
    expect(new Set(toGrayscale(rgba))).toEqual(new Set([200]));
  });

  it("la estación no clasifica fotogramas borrosos: espera a la pieza quieta", async () => {
    const classify = vi.fn(async (): Promise<ModelResult> => ({
      verdict: "OK",
      confidence: 0.95,
      inferenceMs: 100,
      photo: async () => new Blob([]),
    }));
    const engine = new StationEngine({
      config: { ...DEFAULT_STATION_CONFIG },
      context: { batchId: "lote-1", modelVersion: "1.0.0", threshold: 0.24 },
      background: background(),
      queue: createMemoryQueue(),
      classify,
      newId: () => crypto.randomUUID(),
      now: () => new Date("2026-11-28T15:00:00Z"),
      lastPieceNumber: 0,
    });
    // El primer fotograma nítido todavía difiere del anterior borroso: cuenta como movimiento.
    const sequence = [pieceFrame(-8, 6), pieceFrame(-4, 6), pieceFrame(0, 4), pieceFrame(), pieceFrame(), pieceFrame(), pieceFrame()];
    const results = [];
    let t = 0;
    for (const f of sequence) results.push(await engine.processFrame(f, (t += 100)));
    expect(classify).toHaveBeenCalledTimes(1);
    expect(results.findIndex(Boolean)).toBe(6); // tercer fotograma quieto respecto del anterior
    expect(results[6]?.warnings).toEqual([]);
  });
});
