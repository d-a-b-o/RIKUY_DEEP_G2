/**
 * Sustituto de las Server Actions de /panel/inspeccion para la página de
 * cámara simulada (camera-server.mjs), que monta el Inspector sin Next. No hay
 * lotes, así que la pantalla clasifica pero no registra.
 */
const unavailable = { ok: false as const, code: "UNAVAILABLE" as const, message: "Sin servidor en el entorno simulado" };

export async function loadInspectionContext() {
  return { ok: true as const, data: { batches: [], shifts: [], activeShiftId: null } };
}

export async function loadBatchTotals() {
  return unavailable;
}

export async function requestImageUpload() {
  return unavailable;
}

export async function saveInspection() {
  return unavailable;
}
