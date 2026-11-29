import { persistManualInspection, type PendingManualInspection, type SaveDeps, type Target } from "./manual-save";

export const INSPECTION_IMAGE_TYPES = "image/jpeg,image/png";
export const MAX_INSPECTION_IMAGE_BYTES = 5 * 1024 * 1024;
export class InspectionFileError extends Error {}

export function inspectionFileError(file: Pick<File, "type" | "size">): string | null {
  if (!INSPECTION_IMAGE_TYPES.split(",").includes(file.type)) {
    return "El archivo no es una imagen JPG o PNG.";
  }
  if (file.size > MAX_INSPECTION_IMAGE_BYTES) return "La imagen supera el límite de 5 MB.";
  return null;
}

export async function decodeInspectionFile(file: File): Promise<ImageBitmap> {
  const error = inspectionFileError(file);
  if (error) throw new InspectionFileError(error);
  const signature = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  const expected = file.type === "image/png"
    ? [137, 80, 78, 71, 13, 10, 26, 10]
    : [255, 216, 255];
  if (!expected.every((byte, index) => signature[index] === byte)) {
    throw new InspectionFileError("No se pudo leer la imagen. El archivo no contiene un JPG o PNG válido.");
  }
  try {
    return await createImageBitmap(file, { imageOrientation: "from-image" });
  } catch {
    throw new InspectionFileError("No se pudo leer la imagen. Prueba con otro archivo.");
  }
}

export type BatchVerdict = Pick<PendingManualInspection, "predictedVerdict" | "confidence">;
export type BatchInput =
  | { kind: "file"; file: File }
  | { kind: "camera"; photo: Blob; capturedAt: string };

export type BatchItem = { id: string; label: string } & (
  | { status: "queued"; input: BatchInput }
  | { status: "saved"; verdict: BatchVerdict; inspectionId: string }
  | { status: "retry"; message: string; pending: PendingManualInspection; input?: never }
  | { status: "failed"; message: string; input?: BatchInput; verdict?: BatchVerdict }
);

export async function processBatchItem(
  item: Extract<BatchItem, { status: "queued" | "retry" }>,
  target: Target,
  prepare: (input: BatchInput, id: string) => Promise<PendingManualInspection>,
  deps: SaveDeps,
): Promise<BatchItem> {
  const identity = { id: item.id, label: item.label };
  let pending: PendingManualInspection;
  try {
    pending = item.status === "retry" ? item.pending : await prepare(item.input, item.id);
  } catch (error) {
    if (error instanceof InspectionFileError) return { ...identity, status: "failed", message: error.message };
    return {
      ...identity, status: "failed", input: item.input,
      message: "No se pudo analizar la imagen. Comprueba que se pueda abrir y vuelve a intentarlo.",
    };
  }
  const verdict = { predictedVerdict: pending.predictedVerdict, confidence: pending.confidence };
  const result = await persistManualInspection(pending, target, deps);
  if (result.ok) return { ...identity, status: "saved", verdict, inspectionId: result.id };
  return result.retryable
    ? { ...identity, status: "retry", message: result.message, pending: result.pending }
    : { ...identity, status: "failed", message: result.message, verdict };
}

export function batchDecision(ok: number, defective: number, threshold: number) {
  const total = ok + defective;
  const defectRate = total > 0 ? defective / total : 0;
  return { defectRate, recommendation: total > 0 ? defectRate >= threshold ? "REJECT" : "RELEASE" : null };
}

export function summarizeBatch(items: readonly BatchItem[], rejectThreshold: number) {
  let ok = 0;
  let defective = 0;
  let queued = 0;
  let failed = 0;
  for (const item of items) {
    if (item.status === "queued") queued++;
    else if (item.status !== "saved") failed++;
    else if (item.verdict.predictedVerdict === "DEFECTIVE") defective++;
    else ok++;
  }
  const registered = ok + defective;
  const { defectRate, recommendation: decision } = batchDecision(ok, defective, rejectThreshold);
  const recommendation = registered > 0 && !queued && !failed
    ? decision
    : null;
  return { ok, defective, queued, failed, registered, defectRate, recommendation };
}
