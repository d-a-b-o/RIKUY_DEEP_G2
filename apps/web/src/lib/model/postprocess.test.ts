import * as tf from "@tensorflow/tfjs-core";
import "@tensorflow/tfjs-backend-cpu";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { classify } from "./manifest";
import { centerSquareCrop, drawModelInput, resizeModelPixels, sourceSize } from "./preprocess";

/**
 * PT2 · RIKDP-258 · Preprocesamiento y postproceso TF.js (umbral → veredicto).
 * Complementa preprocess.test.ts y manifest.test.ts.
 */

beforeAll(async () => {
  await tf.setBackend("cpu");
  await tf.ready();
});

const THRESHOLD = 0.2437;

function fakeCanvas(context: object | null = { imageSmoothingEnabled: true, drawImage: vi.fn() }) {
  return { width: 0, height: 0, getContext: vi.fn(() => context) } as unknown as HTMLCanvasElement;
}

describe("preprocesamiento (RIKDP-258)", () => {
  it("el recorte cuadrado siempre cabe en la imagen y está centrado", () => {
    for (const [w, h] of [[1920, 1080], [1080, 1920], [401, 400], [3, 7], [1, 1]]) {
      const { sx, sy, size } = centerSquareCrop(w, h);
      expect(size).toBe(Math.min(w, h));
      expect(sx + size).toBeLessThanOrEqual(w);
      expect(sy + size).toBeLessThanOrEqual(h);
      expect(Math.abs(w - size - 2 * sx)).toBeLessThanOrEqual(1);
      expect(Math.abs(h - size - 2 * sy)).toBeLessThanOrEqual(1);
    }
  });

  it("rechaza dimensiones de entrada del modelo inválidas antes de dibujar", () => {
    const canvas = fakeCanvas();
    const source = { width: 800, height: 600 } as HTMLCanvasElement;
    for (const input of [{ width: 0, height: 400 }, { width: 400.5, height: 400 }, { width: 400, height: -1 }]) {
      expect(() => drawModelInput(source, canvas, input)).toThrow(RangeError);
    }
    expect(canvas.getContext).not.toHaveBeenCalled();
  });

  it("avisa si el navegador no da un contexto 2D", () => {
    expect(() => drawModelInput({ width: 10, height: 10 } as HTMLCanvasElement, fakeCanvas(null), { width: 4, height: 4 })).toThrow(
      "canvas 2D",
    );
  });

  it("un video que aún no carga (0×0) no llega al modelo", () => {
    expect(() => drawModelInput({ width: 0, height: 0 } as HTMLCanvasElement, fakeCanvas(), { width: 400, height: 400 })).toThrow(
      RangeError,
    );
  });

  it("sourceSize usa width/height para canvas e ImageBitmap", () => {
    expect(sourceSize({ width: 640, height: 480 } as ImageBitmap)).toEqual({ width: 640, height: 480 });
  });

  it("el resize mantiene una imagen uniforme sin cambiar su valor y da la forma pedida", () => {
    const output = tf.tidy(() => resizeModelPixels(tf, tf.fill([7, 5, 3], 128, "float32") as tf.Tensor3D, { width: 4, height: 6 }));
    expect(output.shape).toEqual([6, 4, 3]);
    expect(new Set(output.dataSync())).toEqual(new Set([128]));
    output.dispose();
  });

  it("al mismo tamaño el resize half-pixel devuelve los mismos píxeles", () => {
    const values = Array.from({ length: 4 * 4 * 3 }, (_, i) => (i * 37) % 256);
    const output = tf.tidy(() => resizeModelPixels(tf, tf.tensor3d(values, [4, 4, 3], "float32"), { width: 4, height: 4 }));
    expect(Array.from(output.dataSync())).toEqual(values);
    output.dispose();
  });

  it("los valores interpolados quedan dentro del rango de la imagen de entrada", () => {
    const values = Array.from({ length: 9 * 9 }, (_, i) => (i * 53) % 256);
    const output = tf.tidy(() => resizeModelPixels(tf, tf.tensor3d(values, [9, 9, 1], "float32"), { width: 4, height: 4 }));
    const data = output.dataSync();
    expect(Math.min(...data)).toBeGreaterThanOrEqual(Math.min(...values));
    expect(Math.max(...data)).toBeLessThanOrEqual(Math.max(...values));
    output.dispose();
  });
});

describe("postproceso: umbral → veredicto (RIKDP-258)", () => {
  it("justo debajo del umbral es OK y justo en el umbral es DEFECTIVE", () => {
    expect(classify(THRESHOLD - 1e-9, THRESHOLD).verdict).toBe("OK");
    expect(classify(THRESHOLD, THRESHOLD).verdict).toBe("DEFECTIVE");
  });

  it("los extremos 0 y 1 son válidos y dan confianza total", () => {
    expect(classify(0, THRESHOLD)).toEqual({ verdict: "OK", confidence: 1, defectProbability: 0, thresholdApplied: THRESHOLD });
    expect(classify(1, THRESHOLD)).toEqual({ verdict: "DEFECTIVE", confidence: 1, defectProbability: 1, thresholdApplied: THRESHOLD });
  });

  it("el veredicto es monótono: a mayor probabilidad nunca vuelve a OK", () => {
    let seenDefective = false;
    for (let i = 0; i <= 1000; i += 1) {
      const { verdict } = classify(i / 1000, THRESHOLD);
      if (seenDefective) expect(verdict).toBe("DEFECTIVE");
      seenDefective ||= verdict === "DEFECTIVE";
    }
    expect(seenDefective).toBe(true);
  });

  it("la confianza es la probabilidad de la clase elegida", () => {
    for (const p of [0.01, 0.2, 0.2437, 0.5, 0.99]) {
      const result = classify(p, THRESHOLD);
      expect(result.confidence).toBeCloseTo(result.verdict === "DEFECTIVE" ? p : 1 - p, 12);
      expect(result.defectProbability).toBe(p);
    }
  });

  it("con umbral bajo (recall alto), una pieza dudosa se marca defectuosa aunque su confianza sea < 50 %", () => {
    expect(classify(0.3, THRESHOLD)).toMatchObject({ verdict: "DEFECTIVE", confidence: 0.3 });
  });

  it("el umbral aplicado viaja con el resultado para la trazabilidad", () => {
    expect(classify(0.5, 0.7)).toMatchObject({ verdict: "OK", thresholdApplied: 0.7 });
  });

  it.each([[Number.POSITIVE_INFINITY], [Number.NEGATIVE_INFINITY]])("rechaza la probabilidad %s", (p) => {
    expect(() => classify(p, THRESHOLD)).toThrow(RangeError);
  });
});
