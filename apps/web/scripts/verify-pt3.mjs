import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { cpSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const web = fileURLToPath(new URL("..", import.meta.url));
const local = process.argv.includes("--local");
const runR2 = process.argv.includes("--r2");
const migration = "20990101000000_pt3_rollback_probe";
const deployed = "SELECT 1;\n";
const failed = `DO $probe$
BEGIN
  CREATE TABLE "pt3_rollback_probe" (id integer NOT NULL);
  INSERT INTO "pt3_rollback_probe" VALUES (1);
  RAISE EXCEPTION 'PT3_ROLLBACK_PROBE';
END
$probe$;
`;

function requireResult(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const raw = process.env.PT3_NEON_DATABASE_URL;
  requireResult(raw, "Falta PT3_NEON_DATABASE_URL.");
  const connection = new URL(raw);
  const loopback = ["127.0.0.1", "localhost"].includes(connection.hostname);
  const neonDirect = connection.hostname.endsWith(".neon.tech") && !connection.hostname.includes("-pooler");
  requireResult(local ? loopback : neonDirect, "Usa la conexión directa de Neon dev o --local con PostgreSQL en loopback.");
  if (!local) connection.searchParams.set("sslmode", "verify-full");
  connection.searchParams.delete("schema");

  const schema = `pt3_${randomUUID().replaceAll("-", "")}`;
  const prismaUrl = new URL(connection);
  prismaUrl.searchParams.set("schema", schema);
  const env = {
    ...process.env, DATABASE_URL: prismaUrl.href, DIRECT_URL: prismaUrl.href,
    DATABASE_URL_UNPOOLED: prismaUrl.href, PT3_SCHEMA: schema, PT3_DATABASE_URL: connection.href,
    PT3_RUN_REAL_R2: runR2 ? "1" : "", PT3_LOCAL: local ? "1" : "",
  };
  const temp = mkdtempSync(join(tmpdir(), "rikdp-pt3-"));
  const db = new Client({ connectionString: connection.href });
  let created = false;

  function prisma(args, diagnostic = "") {
    const config = join(temp, "prisma.config.mjs");
    const result = spawnSync(process.execPath, [join(web, "node_modules/prisma/build/index.js"), ...args, "--config", config], {
      cwd: web, env, encoding: "utf8", timeout: 180_000,
    });
    const output = (result.stdout ?? "") + (result.stderr ?? "");
    const codes = [...new Set(output.match(/\bP\d{4}\b/g) ?? [])].join(", ");
    requireResult(diagnostic ? result.status !== 0 && output.includes(diagnostic) : result.status === 0,
      `Prisma ${args.slice(0, 2).join(" ")} no obtuvo el resultado esperado${codes ? ` (${codes})` : ""}.`);
  }

  async function history() {
    return (await db.query('SELECT migration_name, finished_at, rolled_back_at FROM "_prisma_migrations"')).rows;
  }

  try {
    await db.connect();
    await db.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    await db.query(`SET search_path TO "${schema}"`);
    const migrations = join(temp, "migrations");
    cpSync(join(web, "prisma/migrations"), migrations, { recursive: true });
    const configuration = { schema: join(web, "prisma/schema.prisma"), migrations: { path: migrations } };
    writeFileSync(join(temp, "prisma.config.mjs"),
      `export default { ...${JSON.stringify(configuration)}, datasource: { url: process.env.DIRECT_URL } };\n`);

    prisma(["migrate", "deploy"]);
    prisma(["migrate", "diff", "--from-config-datasource", "--to-schema", resolve(web, "prisma/schema.prisma"), "--exit-code"]);
    const baseline = await history();
    requireResult(baseline.length > 0 && baseline.every((row) => row.finished_at && !row.rolled_back_at),
      "El esquema inicial no tiene todas las migraciones aplicadas.");
    console.log(`RIKDP-113: ${baseline.length} migraciones aplicadas desde cero. Esquema sincronizado.`);

    const reference = randomUUID();
    await db.query('INSERT INTO "company" (id, name, updated_at) VALUES ($1, $2, now())', [reference, "PT3 control"]);
    const pendingDir = join(migrations, migration);
    mkdirSync(pendingDir);
    const sql = join(pendingDir, "migration.sql");
    writeFileSync(sql, failed);
    prisma(["migrate", "deploy"], "PT3_ROLLBACK_PROBE");
    let runs = (await history()).filter((row) => row.migration_name === migration);
    requireResult(runs.length === 1 && !runs[0].finished_at && !runs[0].rolled_back_at, "No consta la migración fallida.");
    const probe = await db.query("SELECT to_regclass('pt3_rollback_probe') AS object");
    requireResult(probe.rows[0].object === null, "El cambio de la migración fallida persistió.");
    requireResult((await db.query('SELECT 1 FROM "company" WHERE id = $1', [reference])).rowCount === 1,
      "Se perdió el registro anterior a la migración.");
    prisma(["migrate", "resolve", "--rolled-back", migration]);
    writeFileSync(sql, deployed);
    prisma(["migrate", "deploy"]);
    runs = (await history()).filter((row) => row.migration_name === migration);
    requireResult(runs.length === 2 && runs.some((row) => row.rolled_back_at) && runs.some((row) => row.finished_at),
      "No se pudo comprobar el historial de rollback y reaplicación.");
    prisma(["migrate", "diff", "--from-config-datasource", "--to-schema", resolve(web, "prisma/schema.prisma"), "--exit-code"]);
    console.log(`RIKDP-113: rollback y reaplicación verificados en ${local ? "PostgreSQL local" : "Neon dev"}.`);

    if (runR2) {
      const checked = spawnSync(process.execPath, [join(web, "node_modules/vitest/vitest.mjs"), "run", "src/lib/inspections/pt3-real-r2.test.ts"], {
        cwd: web, env, stdio: "inherit", timeout: 150_000,
      });
      requireResult(checked.status === 0, "No se acreditó RIKDP-151.");
    }
  } finally {
    try {
      if (created) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await db.end();
      rmSync(temp, { recursive: true, force: true });
    }
  }
}

main().catch((error) => {
  // Los errores de red pueden incluir datos de conexión. No volcar el objeto.
  if (error instanceof Error && /^(Falta |Usa |Prisma |El |No |Se )/.test(error.message)) {
    console.error(error.message);
  } else {
    console.error("Falló la preparación o limpieza de la base de prueba de PT3.");
  }
  process.exitCode = 1;
});
