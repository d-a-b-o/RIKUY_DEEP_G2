import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { PrismaPg } from "@prisma/adapter-pg";
import { expect, it } from "vitest";
import { PrismaClient } from "@/generated/prisma/client";
import { createImageReadUrl, createImageUpload, getR2Config, imageExists } from "@/lib/storage/r2";
import { presignUrl } from "@/lib/storage/sigv4";
import { correctVerdict, getInspectionTrace, loadActor, recordInspection } from "./service";

it.skipIf(process.env.PT3_RUN_REAL_R2 !== "1")("RIKDP-151: verifica la foto, el historial inmutable y el aislamiento de la empresa", async () => {
  const connectionString = process.env.PT3_DATABASE_URL;
  const schema = process.env.PT3_SCHEMA;
  if (!connectionString || !schema || !/^pt3_[0-9a-f]{32}$/.test(schema)) {
    throw new Error("Ejecuta verify-pt3.mjs con una base aislada.");
  }
  const config = getR2Config();
  const endpoint = new URL(config.endpoint);
  const local = process.env.PT3_LOCAL === "1";
  const allowed = local
    ? ["localhost", "127.0.0.1"].includes(endpoint.hostname)
    : endpoint.protocol === "https:" && endpoint.hostname.endsWith(".r2.cloudflarestorage.com");
  if (!allowed || endpoint.pathname !== "/" || endpoint.username || endpoint.password || endpoint.search || endpoint.hash) {
    throw new Error("Configura el endpoint S3 de Cloudflare R2 para el bucket de pruebas.");
  }

  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString }, { schema }) });
  const deps = { db };
  let imageKey: string | undefined;
  const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
  const photo = readFileSync(new URL("./fixtures/pt3-photo.jpg", import.meta.url));
  const now = new Date();
  try {
    const company = await db.company.create({ data: { name: "PT3 inspecciones" } });
    const outside = await db.company.create({ data: { name: "PT3 otra empresa" } });
    const inspector = await db.user.create({ data: { id: randomUUID(), companyId: company.id,
      name: "PT3 inspector", email: "pt3-inspector@example.test", role: "INSPECTOR" } });
    const stranger = await db.user.create({ data: { id: randomUUID(), companyId: outside.id,
      name: "PT3 externo", email: "pt3-outsider@example.test", role: "INSPECTOR" } });
    const actor = await loadActor(db, inspector.id);
    const outsider = await loadActor(db, stranger.id);
    if (!actor || !outsider) throw new Error("No se cargaron las cuentas aisladas.");
    const part = await db.part.create({ data: { companyId: company.id, code: "PT3-P", name: "Pieza PT3" } });
    const mold = await db.mold.create({ data: { companyId: company.id, partId: part.id, code: "PT3-M" } });
    const batch = await db.batch.create({ data: { companyId: company.id, moldId: mold.id, code: "PT3-L" } });
    const shift = await db.shift.create({ data: { companyId: company.id, name: "PT3",
      startTime: new Date("1970-01-01T06:00:00Z"), endTime: new Date("1970-01-01T14:00:00Z") } });
    const model = await db.modelVersion.create({ data: { version: "0.0.0-pt3", artifactPath: "pt3/model.json",
      inputSize: 400, decisionThreshold: "0.5" } });
    const upload = createImageUpload(company.id, config);
    imageKey = upload.key;
    const input = {
      clientId: randomUUID(), batchId: batch.id, shiftId: shift.id, source: "CAMERA" as const,
      modelVersion: model.version, predictedVerdict: "OK" as const, confidence: 0.91, thresholdApplied: 0.5,
      imageKey, imageSha256: digest(photo), inferenceMs: 42, backend: "WASM" as const, capturedAt: now,
    };
    await expect(recordInspection(deps, actor, input)).rejects.toMatchObject({ code: "IMAGE_NOT_FOUND" });
    const put = await fetch(upload.uploadUrl, { method: upload.method, headers: upload.headers, body: new Uint8Array(photo),
      redirect: "error", signal: AbortSignal.timeout(20_000) });
    expect(put.ok, `PUT R2 HTTP ${put.status}`).toBe(true);
    expect(await imageExists(imageKey, config)).toBe(true);

    const saved = await recordInspection(deps, actor, input);
    expect(saved).toEqual({ id: input.clientId, duplicate: false });
    expect(await recordInspection(deps, actor, input)).toEqual({ id: saved.id, duplicate: true });
    const trace = await getInspectionTrace(deps, actor, saved.id);
    expect(trace).toMatchObject({
      companyId: company.id, inspectorId: inspector.id, batchId: batch.id, shiftId: shift.id, partId: part.id,
      moldId: mold.id, modelVersionId: model.id, predictedVerdict: "OK", currentVerdict: "OK",
      source: "CAMERA", imageKey, imageSha256: input.imageSha256, backend: "WASM", inferenceMs: 42, capturedAt: now,
    });
    expect(Number(trace.thresholdApplied)).toBe(input.thresholdApplied);
    expect(Number(trace.confidence)).toBe(input.confidence);
    expect(trace.events.map((event) => event.type)).toEqual(["CREATED"]);
    if (!trace.imageUrl) throw new Error("El detalle no devolvió una URL firmada.");
    const stored = await fetch(trace.imageUrl, { redirect: "error", signal: AbortSignal.timeout(20_000) });
    expect(stored.ok, `GET R2 HTTP ${stored.status}`).toBe(true);
    expect(digest(Buffer.from(await stored.arrayBuffer()))).toBe(input.imageSha256);
    await expect(getInspectionTrace(deps, outsider, saved.id)).rejects.toMatchObject({ code: "NOT_FOUND" });

    await expect(db.inspection.update({ where: { id: saved.id }, data: { predictedVerdict: "DEFECTIVE" } })).rejects.toThrow();
    await expect(db.inspection.delete({ where: { id: saved.id } })).rejects.toThrow();
    await expect(db.inspectionEvent.deleteMany({ where: { inspectionId: saved.id } })).rejects.toThrow();
    await correctVerdict(deps, actor, { inspectionId: saved.id, newVerdict: "DEFECTIVE", reason: "Corrección controlada PT3" });
    const corrected = await getInspectionTrace(deps, actor, saved.id);
    expect(corrected).toMatchObject({ imageKey, predictedVerdict: "OK", currentVerdict: "DEFECTIVE" });
    expect(corrected.events.map((event) => event.type).sort()).toEqual(["CORRECTED", "CREATED", "FLAGGED_FOR_RETRAINING"]);
  } finally {
    try {
      if (imageKey) {
        const raw = new URL(createImageReadUrl(imageKey, config));
        raw.search = "";
        const signed = presignUrl({ method: "DELETE", url: raw.href, region: "auto", expiresIn: 60,
          credentials: { accessKeyId: config.accessKeyId, secretAccessKey: config.secretAccessKey } });
        const deleted = await fetch(signed, { method: "DELETE", redirect: "error", signal: AbortSignal.timeout(20_000) });
        if (!deleted.ok && deleted.status !== 404) throw new Error(`No se pudo limpiar la foto de prueba en R2 (HTTP ${deleted.status}).`);
      }
    } finally {
      await db.$disconnect();
    }
  }
}, 120_000);
