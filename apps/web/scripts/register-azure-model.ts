import { PrismaPg } from "@prisma/adapter-pg";
import { PrismaClient } from "../src/generated/prisma/client";
import { parseModelManifest } from "../src/lib/model/manifest";

async function main() {
  const { DATABASE_URL, NEXT_PUBLIC_MODEL_MANIFEST_URL } = process.env;
  if (!DATABASE_URL || !NEXT_PUBLIC_MODEL_MANIFEST_URL) throw new Error("Falta la configuración del piloto.");

  const response = await fetch(NEXT_PUBLIC_MODEL_MANIFEST_URL, { signal: AbortSignal.timeout(30_000) });
  if (!response.ok) throw new Error(`No se pudo leer el manifiesto (HTTP ${response.status}).`);
  const manifest = parseModelManifest(await response.json());
  const db = new PrismaClient({ adapter: new PrismaPg({ connectionString: DATABASE_URL }) });
  try {
    await db.$transaction(manifest.versions.map((model) => {
      const data = {
        artifactPath: model.modelPath,
        inputSize: model.input.width,
        decisionThreshold: model.threshold,
      };
      return db.modelVersion.upsert({
        where: { version: model.version },
        create: { version: model.version, ...data },
        update: data,
      });
    }));
    console.log(`Versiones registradas: ${manifest.versions.length}.`);
  } finally {
    await db.$disconnect();
  }
}

main().catch((error: unknown) => {
  console.error(error instanceof Error ? error.name : "No se pudo registrar el modelo.");
  process.exitCode = 1;
});
