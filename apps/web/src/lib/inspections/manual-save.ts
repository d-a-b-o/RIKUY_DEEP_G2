/**
 * Registro de una inspección manual (HU35-T01 y T03): subir la foto a R2 con
 * la URL prefirmada y registrar la inspección (ADR 0005). Sin dependencias del
 * navegador ni del servidor para poder probarlo aislado.
 *
 * La captura se conserva hasta que el registro se confirma: un reintento usa el
 * mismo `clientId` (el servidor lo trata como idempotente) y, si la foto ya
 * subió, no la vuelve a subir.
 */

export type ManualSource = "CAMERA" | "UPLOAD";

export type PendingManualInspection = {
  clientId: string;
  photo: Blob;
  /** Clave en R2 cuando la foto ya se subió. */
  imageKey?: string;
  source: ManualSource;
  modelVersion: string;
  predictedVerdict: "OK" | "DEFECTIVE";
  confidence: number;
  thresholdApplied: number;
  inferenceMs: number;
  backend?: "WEBGL" | "WASM";
  capturedAt: string;
};

export type Target = { batchId: string; shiftId?: string };

type Failure = { ok: false; code: string; message: string };
type Result<T> = { ok: true; data: T } | Failure;

export type SaveDeps = {
  requestUpload(): Promise<Result<{ key: string; uploadUrl: string; headers: Record<string, string> }>>;
  /** PUT de la foto; devuelve el código HTTP. Lanza si no hay red. */
  put(url: string, headers: Record<string, string>, body: Blob): Promise<number>;
  save(input: Record<string, unknown>): Promise<Result<{ id: string; duplicate: boolean }>>;
};

export type SaveOutcome =
  | { ok: true; id: string }
  | { ok: false; message: string; retryable: boolean; pending: PendingManualInspection };

/** Errores que no se arreglan reintentando con la misma cuenta y la misma versión. */
const FINAL_CODES = new Set(["FORBIDDEN", "UNAUTHENTICATED", "UNKNOWN_MODEL", "STORAGE_NOT_CONFIGURED", "INVALID"]);

const failure = (pending: PendingManualInspection, error: Failure): SaveOutcome => ({
  ok: false,
  message: error.message,
  retryable: !FINAL_CODES.has(error.code),
  pending,
});

const NETWORK = "No hay conexión con el servidor. La captura se conserva: vuelve a intentarlo.";

export async function persistManualInspection(
  pending: PendingManualInspection,
  target: Target,
  deps: SaveDeps,
): Promise<SaveOutcome> {
  let current = pending;
  try {
    if (!current.imageKey) {
      const upload = await deps.requestUpload();
      if (!upload.ok) return failure(current, upload);
      const status = await deps.put(upload.data.uploadUrl, upload.data.headers, current.photo);
      if (status < 200 || status >= 300) {
        return failure(current, { ok: false, code: "UPLOAD_FAILED", message: `No se pudo subir la foto (HTTP ${status}). La captura se conserva: vuelve a intentarlo.` });
      }
      current = { ...current, imageKey: upload.data.key };
    }
    const saved = await deps.save({
      clientId: current.clientId,
      batchId: target.batchId,
      ...(target.shiftId ? { shiftId: target.shiftId } : {}),
      source: current.source,
      modelVersion: current.modelVersion,
      predictedVerdict: current.predictedVerdict,
      confidence: current.confidence,
      thresholdApplied: current.thresholdApplied,
      imageKey: current.imageKey,
      inferenceMs: Math.round(current.inferenceMs),
      ...(current.backend ? { backend: current.backend } : {}),
      capturedAt: current.capturedAt,
    });
    if (saved.ok) return { ok: true, id: saved.data.id };
    // Si R2 no tiene la foto, el siguiente intento la vuelve a subir.
    if (saved.code === "IMAGE_NOT_FOUND") current = { ...current, imageKey: undefined };
    return failure(current, saved);
  } catch {
    return { ok: false, message: NETWORK, retryable: true, pending: current };
  }
}
