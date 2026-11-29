import { describe, expect, it, vi } from "vitest";
import { classify } from "@/lib/model/manifest";
import { inspectionFileError, MAX_INSPECTION_IMAGE_BYTES, processBatchItem, summarizeBatch, type BatchItem } from "./manual-batch";
import type { SaveDeps } from "./manual-save";

const threshold = 0.05;
const seeded = (id: string, predictedVerdict: "OK" | "DEFECTIVE"): BatchItem => ({
  id, label: id, status: "saved", inspectionId: id, verdict: { predictedVerdict, confidence: 0.9 },
});

describe("HU39 y PT2: resumen y validación", () => {
  it("recomienda según el umbral inclusivo y evita recomendar sobre resultados parciales", () => {
    const passing = Array.from({ length: 19 }, (_, index) => seeded(String(index), "OK"));
    expect(summarizeBatch([], threshold).recommendation).toBeNull();
    expect(summarizeBatch(passing, threshold).recommendation).toBe("RELEASE");
    expect(summarizeBatch([...passing, seeded("d", "DEFECTIVE")], threshold))
      .toEqual({ registered: 20, ok: 19, defective: 1, defectRate: 0.05, queued: 0, failed: 0, recommendation: "REJECT" });
    expect(summarizeBatch([...passing, { id: "err", label: "err", status: "failed", message: "fallo" }], threshold))
      .toMatchObject({ registered: 19, failed: 1, recommendation: null });
  });

  it("acepta JPG/PNG al límite y rechaza formatos ajenos o imágenes mayores de 5 MB", () => {
    for (const type of ["image/png", "image/jpeg"]) {
      expect(inspectionFileError({ type, size: MAX_INSPECTION_IMAGE_BYTES })).toBeNull();
    }
    expect(inspectionFileError({ type: "image/png", size: MAX_INSPECTION_IMAGE_BYTES + 1 })).toContain("5 MB");
    expect(inspectionFileError({ type: "image/webp", size: 100 })).toContain("JPG o PNG");
  });

  it("conserva la inferencia y la foto si falla el registro y reutiliza el mismo clientId", async () => {
    const file = new File(["foto"], "muestra.png", { type: "image/png" });
    const input = { id: "piece-1", label: file.name, status: "queued", input: { kind: "file", file } } as const;
    const target = { batchId: "lote-A" };
    const decision = classify(0.9, 0.5);
    const prepare = vi.fn(async () => ({
      clientId: input.id, source: "UPLOAD" as const, photo: file, modelVersion: "fixture",
      predictedVerdict: decision.verdict, confidence: decision.confidence,
      thresholdApplied: 0.5, inferenceMs: 2, capturedAt: new Date().toISOString(),
    }));
    const save = vi.fn<SaveDeps["save"]>()
      .mockRejectedValueOnce(new Error("Conexión perdida"))
      .mockResolvedValueOnce({ ok: true, data: { id: "inspection-1", duplicate: true } });
    const deps: SaveDeps = {
      requestUpload: vi.fn<SaveDeps["requestUpload"]>(async () => ({ ok: true, data: { key: "foto", uploadUrl: "https://example.test", headers: {} } })),
      put: vi.fn(async () => 200),
      save,
    };
    const failed = await processBatchItem(input, target, prepare, deps);
    expect(failed).toMatchObject({ status: "retry", pending: { imageKey: "foto", clientId: input.id } });
    if (failed.status !== "retry") throw new Error("La pieza debe poder reintentarse");
    expect(await processBatchItem(failed, target, prepare, deps))
      .toMatchObject({ status: "saved", verdict: { predictedVerdict: "DEFECTIVE", confidence: 0.9 } });
    expect(prepare).toHaveBeenCalledTimes(1);
    expect(deps.put).toHaveBeenCalledTimes(1);
    expect(save.mock.calls.map(([body]) => body.clientId)).toEqual([input.id, input.id]);
  });
});
