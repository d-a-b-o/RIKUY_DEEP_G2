import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { Client } from "pg";

const web = fileURLToPath(new URL("..", import.meta.url));
const local = process.argv.includes("--local");

function requireResult(condition, message) {
  if (!condition) throw new Error(message);
}

async function main() {
  const raw = process.env.PT3_DATABASE_URL;
  requireResult(raw, "Falta PT3_DATABASE_URL.");
  const connection = new URL(raw);
  const loopback = ["127.0.0.1", "localhost"].includes(connection.hostname);
  requireResult(local ? loopback : !loopback, "Usa PostgreSQL de prueba o --local con PostgreSQL en loopback.");
  if (!local) connection.searchParams.set("sslmode", "verify-full");
  connection.searchParams.delete("schema");

  const schema = `pt3_${randomUUID().replaceAll("-", "")}`;
  const prismaUrl = new URL(connection);
  prismaUrl.searchParams.set("schema", schema);
  const env = {
    ...process.env, DATABASE_URL: prismaUrl.href, DIRECT_URL: prismaUrl.href,
    DATABASE_URL_UNPOOLED: prismaUrl.href, PT3_SCHEMA: schema, PT3_DATABASE_URL: connection.href,
    PT3_RUN_REAL_R2: "1", PT3_LOCAL: local ? "1" : "",
  };
  const db = new Client({ connectionString: connection.href });
  let created = false;

  try {
    await db.connect();
    await db.query(`CREATE SCHEMA "${schema}"`);
    created = true;
    const migrated = spawnSync(process.execPath, [join(web, "node_modules/prisma/build/index.js"), "migrate", "deploy"], {
      cwd: web, env, encoding: "utf8", timeout: 180_000,
    });
    requireResult(migrated.status === 0, "Prisma no pudo preparar el esquema de prueba para RIKDP-151.");

    const checked = spawnSync(process.execPath, [join(web, "node_modules/vitest/vitest.mjs"), "run", "src/lib/inspections/pt3-real-r2.test.ts"], {
      cwd: web, env, stdio: "inherit", timeout: 150_000,
    });
    requireResult(checked.status === 0, "No se acreditó RIKDP-151.");
  } finally {
    try {
      if (created) await db.query(`DROP SCHEMA "${schema}" CASCADE`);
    } finally {
      await db.end();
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
