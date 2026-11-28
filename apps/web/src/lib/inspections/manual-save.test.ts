import { describe, expect, it, vi } from "vitest";
import { persistManualInspection, type PendingManualInspection, type SaveDeps } from "./manual-save";

const pending = (overrides: Partial<PendingManualInspection> = {}): PendingManualInspection => ({
  clientId: "00000000-0000-4000-8000-000000000001",
  photo: new Blob(["jpg"], { type: "image/jpeg" }),
  source: "CAMERA",
  modelVersion: "1.0.0",
  predictedVerdict: "DEFECTIVE",
  confidence: 0.91,
  thresholdApplied: 0.2649,
  inferenceMs: 183.7,
  backend: "WEBGL",
  capturedAt: "2026-11-28T15:00:00.000Z",
  ...overrides,
});

function deps(overrides: Partial<SaveDeps> = {}): SaveDeps {
  return {
    requestUpload: vi.fn(async () => ({
      ok: true as const,
      data: { key: "companies/c1/inspections/2026/11/a.jpg", uploadUrl: "https://r2/a", headers: { "content-type": "image/jpeg" } },
    })),
    put: vi.fn(async () => 200),
    save: vi.fn(async () => ({ ok: true as const, data: { id: "insp-1", duplicate: false } })),
    ...overrides,
  };
}

describe("persistManualInspection", () => {
  it("sube la foto y registra la inspección con la clave, el lote y el turno", async () => {
    const d = deps();
    const outcome = await persistManualInspection(pending(), { batchId: "lote-1", shiftId: "turno-1" }, d);
    expect(outcome).toEqual({ ok: true, id: "insp-1" });
    expect(d.put).toHaveBeenCalledWith("https://r2/a", { "content-type": "image/jpeg" }, expect.any(Blob));
    expect(d.save).toHaveBeenCalledWith({
      clientId: "00000000-0000-4000-8000-000000000001",
      batchId: "lote-1",
      shiftId: "turno-1",
      source: "CAMERA",
      modelVersion: "1.0.0",
      predictedVerdict: "DEFECTIVE",
      confidence: 0.91,
      thresholdApplied: 0.2649,
      imageKey: "companies/c1/inspections/2026/11/a.jpg",
      inferenceMs: 184,
      backend: "WEBGL",
      capturedAt: "2026-11-28T15:00:00.000Z",
    });
  });

  it("sin turno elegido deja que el servidor use el turno activo", async () => {
    const d = deps();
    await persistManualInspection(pending(), { batchId: "lote-1" }, d);
    expect(vi.mocked(d.save).mock.calls[0][0]).not.toHaveProperty("shiftId");
  });

  it("si la subida falla conserva la captura, no registra y permite reintentar", async () => {
    const d = deps({ put: vi.fn(async () => 503) });
    const outcome = await persistManualInspection(pending(), { batchId: "lote-1" }, d);
    expect(outcome).toMatchObject({ ok: false, retryable: true });
    if (outcome.ok) throw new Error("esperaba un fallo");
    expect(outcome.pending.imageKey).toBeUndefined();
    expect(outcome.pending.photo).toBeInstanceOf(Blob);
    expect(d.save).not.toHaveBeenCalled();
  });

  it("sin red conserva la captura y la clave ya subida", async () => {
    const d = deps({ save: vi.fn(async () => Promise.reject(new TypeError("Failed to fetch"))) });
    const outcome = await persistManualInspection(pending(), { batchId: "lote-1" }, d);
    if (outcome.ok) throw new Error("esperaba un fallo");
    expect(outcome.retryable).toBe(true);
    expect(outcome.pending.imageKey).toBe("companies/c1/inspections/2026/11/a.jpg");
  });

  it("el reintento no vuelve a subir una foto que ya está en R2 y usa el mismo clientId", async () => {
    const d = deps();
    const outcome = await persistManualInspection(pending({ imageKey: "companies/c1/inspections/2026/11/a.jpg" }), { batchId: "lote-2" }, d);
    expect(outcome.ok).toBe(true);
    expect(d.requestUpload).not.toHaveBeenCalled();
    expect(d.put).not.toHaveBeenCalled();
    expect(vi.mocked(d.save).mock.calls[0][0]).toMatchObject({ clientId: "00000000-0000-4000-8000-000000000001", batchId: "lote-2" });
  });

  it("si R2 no tiene la foto, el siguiente intento la vuelve a subir", async () => {
    const d = deps({ save: vi.fn(async () => ({ ok: false as const, code: "IMAGE_NOT_FOUND", message: "La foto no se subió a R2" })) });
    const outcome = await persistManualInspection(pending({ imageKey: "companies/c1/x.jpg" }), { batchId: "lote-1" }, d);
    if (outcome.ok) throw new Error("esperaba un fallo");
    expect(outcome.retryable).toBe(true);
    expect(outcome.pending.imageKey).toBeUndefined();
  });

  it.each([
    ["BATCH_CLOSED", true],
    ["NO_ACTIVE_SHIFT", true],
    ["UNAVAILABLE", true],
    ["FORBIDDEN", false],
    ["UNKNOWN_MODEL", false],
    ["STORAGE_NOT_CONFIGURED", false],
  ])("el error %s es reintentable: %s", async (code, retryable) => {
    const d = deps({ save: vi.fn(async () => ({ ok: false as const, code, message: "x" })) });
    const outcome = await persistManualInspection(pending(), { batchId: "lote-1" }, d);
    expect(outcome).toMatchObject({ ok: false, retryable });
  });

  it("si no se puede pedir la URL de subida no intenta el PUT", async () => {
    const d = deps({
      requestUpload: vi.fn(async () => ({ ok: false as const, code: "STORAGE_NOT_CONFIGURED", message: "El almacenamiento de imágenes no está configurado" })),
    });
    const outcome = await persistManualInspection(pending(), { batchId: "lote-1" }, d);
    expect(outcome).toMatchObject({ ok: false, retryable: false, message: "El almacenamiento de imágenes no está configurado" });
    expect(d.put).not.toHaveBeenCalled();
  });
});
