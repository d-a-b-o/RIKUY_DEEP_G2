import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync } from "node:fs";
import { hashPassword } from "better-auth/crypto";
import { Client } from "pg";
import { createAccount } from "../e2e/support/accounts";
import { seedBulkInspections } from "../e2e/support/inspections";

async function main() {
  const dbUrl = new URL(process.env.DATABASE_URL ?? "");
  const base = new URL(process.env.PT5_BASE_URL ?? "http://localhost:3100");
  const loopback = ["localhost", "127.0.0.1", "[::1]"];
  if (process.env.PT5_DISPOSABLE_DB !== "1" || !loopback.includes(dbUrl.hostname) ||
      base.protocol !== "http:" || !loopback.includes(base.hostname)) {
    throw new Error("PT5 requiere la aplicación local y una base desechable (PT5_DISPOSABLE_DB=1).");
  }

  // La referencia Next se genera para cada compilación de producción.
  const { node } = JSON.parse(readFileSync(".next/server/server-reference-manifest.json", "utf8"));
  const actionId = Object.keys(node).find((id) =>
    node[id].exportedName === "syncStationBatch" && node[id].workers["app/panel/estacion/page"]);
  if (!actionId) throw new Error("Ejecuta npm run build para generar la referencia de la estación.");

  const admin = await createAccount("ADMIN");
  await seedBulkInspections(admin.email, 10_000);
  const db = new Client({ connectionString: dbUrl.href });
  await db.connect();
  try {
    const { rows: [fixture] } = await db.query<{ company_id: string; batch_id: string; version: string }>(
      `SELECT i.company_id, i.batch_id, m.version FROM inspection i
       JOIN "user" u ON u.id = i.inspector_id JOIN model_version m ON m.id = i.model_version_id
       WHERE u.email = $1 LIMIT 1`, [admin.email],
    );
    const userId = randomUUID();
    const email = `pt5-${userId}@rikuydeep.test`;
    const password = randomUUID();
    await db.query(
      `INSERT INTO "user" (id, company_id, name, email, email_verified, role, updated_at)
       VALUES ($1, $2, 'Estación PT5', $3, true, 'STATION', now())`, [userId, fixture.company_id, email],
    );
    await db.query(
      `INSERT INTO account (id, user_id, account_id, provider_id, password, updated_at)
       VALUES ($1, $2, $2, 'credential', $3, now())`, [randomUUID(), userId, await hashPassword(password)],
    );
    await db.query(
      `INSERT INTO station (id, company_id, user_id, name, line, current_batch_id, updated_at)
       VALUES ($1, $2, $3, 'Estación PT5', 'Línea PT5', $4, now())`,
      [randomUUID(), fixture.company_id, userId, fixture.batch_id],
    );

    mkdirSync("test-results", { recursive: true });
    const result = spawnSync(process.env.K6_BIN ?? "k6", ["run", "../../tests/load/pt5.js"], {
      stdio: "inherit",
      env: {
        ...process.env,
        PT5_ORIGIN: base.origin,
        PT5_DASHBOARD_EMAIL: admin.email,
        PT5_DASHBOARD_PASSWORD: admin.password,
        PT5_STATION_EMAIL: email,
        PT5_STATION_PASSWORD: password,
        PT5_ACTION_ID: actionId,
        PT5_BATCH_ID: fixture.batch_id,
        PT5_MODEL_VERSION: fixture.version,
      },
    });
    if (result.error) throw result.error;
    if (result.status !== 0) throw new Error(`k6 terminó con código ${result.status}`);

    const summary = JSON.parse(readFileSync("test-results/pt5-k6.json", "utf8"));
    const expected = summary.metrics.inspection_ok.values.count;
    const { rows: [persisted] } = await db.query<{ inspections: number; events: number }>(
      `SELECT count(DISTINCT i.id)::int AS inspections, count(e.id)::int AS events
       FROM inspection i LEFT JOIN inspection_event e ON e.inspection_id = i.id AND e.type = 'CREATED'
       WHERE i.company_id = $1 AND i.source = 'LINE'`, [fixture.company_id],
    );
    if (persisted.inspections !== expected || persisted.events !== expected) {
      throw new Error(`Se esperaban ${expected} inspecciones y eventos. Resultado: ${JSON.stringify(persisted)}`);
    }
    console.log(`PostgreSQL confirmó ${expected} inspecciones de línea y ${expected} eventos CREATED.`);
  } finally {
    await db.end();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : "Falló el perfil de carga PT5.");
  process.exitCode = 1;
});
