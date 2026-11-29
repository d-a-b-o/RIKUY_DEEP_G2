import { randomUUID } from "node:crypto";
import { Client } from "pg";

/**
 * Inspecciones de prueba para Playwright (HU40, HU42), insertadas directamente
 * en Postgres en la empresa de la cuenta indicada.
 */

export type SeededInspections = { ids: string[]; batchCode: string; modelVersion: string };

export async function seedInspections(email: string, count = 3): Promise<SeededInspections> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string; company_id: string }>(
      `SELECT id, company_id FROM "user" WHERE email = $1`,
      [email],
    );
    const user = rows[0];
    if (!user?.company_id) throw new Error(`La cuenta ${email} no tiene empresa`);
    const companyId = user.company_id;
    const suffix = randomUUID().slice(0, 8);
    const [partId, moldId, batchId, shiftId, modelId] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
    const modelVersion = `e2e-${suffix}`;
    const batchCode = `L-E2E-${suffix}`;

    await client.query("BEGIN");
    await client.query(`INSERT INTO part (id, company_id, code, name, updated_at) VALUES ($1, $2, 'IMP-E2E', 'Impulsor E2E', now())`, [
      partId,
      companyId,
    ]);
    await client.query(`INSERT INTO mold (id, company_id, part_id, code, updated_at) VALUES ($1, $2, $3, 'M-E2E', now())`, [
      moldId,
      companyId,
      partId,
    ]);
    await client.query(`INSERT INTO batch (id, company_id, mold_id, code) VALUES ($1, $2, $3, $4)`, [batchId, companyId, moldId, batchCode]);
    await client.query(
      `INSERT INTO shift (id, company_id, name, start_time, end_time, updated_at) VALUES ($1, $2, 'Turno E2E', '00:00', '23:59', now())`,
      [shiftId, companyId],
    );
    await client.query(
      `INSERT INTO model_version (id, version, artifact_path, input_size, decision_threshold) VALUES ($1, $2, 'e2e/model.json', 400, 0.2437)`,
      [modelId, modelVersion],
    );
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const id = randomUUID();
      const verdict = i === 0 ? "DEFECTIVE" : "OK";
      await client.query(
        `INSERT INTO inspection (id, company_id, batch_id, shift_id, mold_id, part_id, inspector_id, model_version_id, source,
           predicted_verdict, current_verdict, confidence, threshold_applied, image_key, captured_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'CAMERA', $9, $9, 0.9123, 0.2437, $10, now() - ($11 || ' minutes')::interval)`,
        [id, companyId, batchId, shiftId, moldId, partId, user.id, modelId, verdict, `${companyId}/e2e/${id}.jpg`, String(i * 5)],
      );
      await client.query(
        `INSERT INTO inspection_event (id, company_id, inspection_id, type, new_verdict, actor_id) VALUES ($1, $2, $3, 'CREATED', $4, $5)`,
        [randomUUID(), companyId, id, verdict, user.id],
      );
      ids.push(id);
    }
    await client.query("COMMIT");
    return { ids, batchCode, modelVersion };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}

/**
 * PT5 · RIKDP-205: carga masiva de inspecciones de los últimos 7 días para medir
 * el dashboard con volumen. Usa un solo INSERT con generate_series: 4 moldes,
 * 3 turnos y ~3 % de defectuosas, repartidas a lo largo de la semana.
 */
export async function seedBulkInspections(email: string, count: number): Promise<void> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const { rows } = await client.query<{ id: string; company_id: string }>(`SELECT id, company_id FROM "user" WHERE email = $1`, [
      email,
    ]);
    const user = rows[0];
    if (!user?.company_id) throw new Error(`La cuenta ${email} no tiene empresa`);
    const companyId = user.company_id;
    const suffix = randomUUID().slice(0, 8);
    const partId = randomUUID();
    const modelId = randomUUID();
    const molds = Array.from({ length: 4 }, () => randomUUID());
    const shifts = Array.from({ length: 3 }, () => randomUUID());
    const batchId = randomUUID();

    await client.query("BEGIN");
    await client.query(`INSERT INTO part (id, company_id, code, name, updated_at) VALUES ($1, $2, 'IMP-PT5', 'Impulsor PT5', now())`, [
      partId,
      companyId,
    ]);
    for (const [i, id] of molds.entries()) {
      await client.query(`INSERT INTO mold (id, company_id, part_id, code, updated_at) VALUES ($1, $2, $3, $4, now())`, [
        id,
        companyId,
        partId,
        `M-PT5-${i + 1}`,
      ]);
    }
    await client.query(`INSERT INTO batch (id, company_id, mold_id, code) VALUES ($1, $2, $3, $4)`, [
      batchId,
      companyId,
      molds[0],
      `L-PT5-${suffix}`,
    ]);
    const hours = [
      ["Mañana PT5", "06:00", "14:00"],
      ["Tarde PT5", "14:00", "22:00"],
      ["Noche PT5", "22:00", "06:00"],
    ];
    for (const [i, id] of shifts.entries()) {
      await client.query(`INSERT INTO shift (id, company_id, name, start_time, end_time, updated_at) VALUES ($1, $2, $3, $4, $5, now())`, [
        id,
        companyId,
        hours[i][0],
        hours[i][1],
        hours[i][2],
      ]);
    }
    await client.query(
      `INSERT INTO model_version (id, version, artifact_path, input_size, decision_threshold) VALUES ($1, $2, 'pt5/model.json', 400, 0.2437)`,
      [modelId, `pt5-${suffix}`],
    );
    // El rango predeterminado incluye hoy y los seis días previos en la zona de la planta.
    await client.query(
      `INSERT INTO inspection (id, company_id, batch_id, shift_id, mold_id, part_id, inspector_id, model_version_id, source,
         predicted_verdict, current_verdict, confidence, threshold_applied, image_key, captured_at)
       SELECT gen_random_uuid()::text, $1, $2, ($3::text[])[1 + n % 3], ($4::text[])[1 + n % 4], $5, $6, $7, 'CAMERA',
              v.verdict::verdict, v.verdict::verdict, 0.9, 0.2437, $1 || '/pt5/' || n || '.jpg',
              now() - (n * (6.0 * 86400 / $8)) * interval '1 second'
         FROM generate_series(0, $8 - 1) AS n
         CROSS JOIN LATERAL (SELECT CASE WHEN n % 33 = 0 THEN 'DEFECTIVE' ELSE 'OK' END AS verdict) v`,
      [companyId, batchId, shifts, molds, partId, user.id, modelId, count],
    );
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    await client.end();
  }
}
