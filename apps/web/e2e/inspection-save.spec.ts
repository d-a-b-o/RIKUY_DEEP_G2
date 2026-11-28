import path from "node:path";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { Client } from "pg";
import { expect, test } from "./fixtures";
import { createAccount, hasDatabase, type TestAccount } from "./support/accounts";
import { startFakeR2, type FakeR2 } from "./support/fake-r2";
import { serveModelFixture } from "./support/model";

/**
 * HU35 · La inspección manual queda registrada con su foto en R2 (RIKDP-192,
 * 193 y 194). Usa el modelo real (E2E_MODEL_DIR) y un R2 simulado: el servidor
 * de Next debe arrancar con R2_ENDPOINT_URL=http://127.0.0.1:<E2E_FAKE_R2_PORT>
 * y valores cualesquiera en R2_IMAGES_BUCKET, R2_ACCESS_KEY_ID y
 * R2_SECRET_ACCESS_KEY. Los datos no se borran: las inspecciones son inmutables.
 */
const modelDir = process.env.E2E_MODEL_DIR;
const manifestUrl = process.env.NEXT_PUBLIC_MODEL_MANIFEST_URL;
const r2Port = Number(process.env.E2E_FAKE_R2_PORT);

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = new Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    return await run(client);
  } finally {
    await client.end();
  }
}

/** Lote abierto y turno de todo el día en la empresa de la cuenta, y la versión del modelo del manifest. */
async function seedPlant(email: string, modelVersion: string): Promise<{ batchCode: string }> {
  const suffix = randomUUID().slice(0, 8);
  const batchCode = `L-HU35-${suffix}`;
  await withClient(async (client) => {
    const { rows } = await client.query<{ company_id: string }>(`SELECT company_id FROM "user" WHERE email = $1`, [email]);
    const companyId = rows[0].company_id;
    const [partId, moldId] = [randomUUID(), randomUUID()];
    await client.query(`INSERT INTO part (id, company_id, code, name, updated_at) VALUES ($1, $2, 'IMP-35', 'Impulsor HU35', now())`, [partId, companyId]);
    await client.query(`INSERT INTO mold (id, company_id, part_id, code, updated_at) VALUES ($1, $2, $3, 'M-35', now())`, [moldId, companyId, partId]);
    await client.query(`INSERT INTO batch (id, company_id, mold_id, code) VALUES ($1, $2, $3, $4)`, [randomUUID(), companyId, moldId, batchCode]);
    await client.query(
      `INSERT INTO shift (id, company_id, name, start_time, end_time, updated_at) VALUES ($1, $2, 'Todo el día', '00:00', '23:59', now())`,
      [randomUUID(), companyId],
    );
    await client.query(
      `INSERT INTO model_version (id, version, artifact_path, input_size, decision_threshold)
       VALUES ($1, $2, 'e2e/model.json', 400, 0.2437) ON CONFLICT (version) DO NOTHING`,
      [randomUUID(), modelVersion],
    );
  });
  return { batchCode };
}

async function inspectionsOf(email: string) {
  return withClient(async (client) => {
    const { rows } = await client.query<{ id: string; source: string; image_key: string; batch_code: string }>(
      `SELECT i.id, i.source, i.image_key, b.code AS batch_code
         FROM inspection i JOIN batch b ON b.id = i.batch_id JOIN "user" u ON u.id = i.inspector_id
        WHERE u.email = $1`,
      [email],
    );
    return rows;
  });
}

test.describe("Registro de la inspección manual (HU35)", () => {
  test.skip(
    !hasDatabase() || !modelDir || !manifestUrl || !r2Port,
    "Necesita DATABASE_URL, E2E_MODEL_DIR, NEXT_PUBLIC_MODEL_MANIFEST_URL y E2E_FAKE_R2_PORT.",
  );
  test.describe.configure({ mode: "serial" });

  let r2: FakeR2;
  let inspector: TestAccount;
  let batchCode: string;

  test.beforeAll(async () => {
    r2 = await startFakeR2(r2Port);
  });
  test.afterAll(async () => {
    await r2?.close();
  });

  test.beforeEach(async ({ page, signInPage }) => {
    inspector = await createAccount("INSPECTOR");
    ({ batchCode } = await seedPlant(inspector.email, "0.9.0"));
    await serveModelFixture(page, modelDir!, manifestUrl!);
    await signInPage.goto("/panel/inspeccion");
    await signInPage.signIn(inspector.email, inspector.password);
    await expect(page).toHaveURL(/\/panel\/inspeccion$/);
    await expect(page.getByRole("main").getByRole("status")).toContainText("Modelo", { timeout: 90_000 });
  });

  test("registra la inspección con su foto y enlaza al detalle", { tag: "@regression" }, async ({ page }) => {
    test.setTimeout(120_000);
    // Un solo lote abierto: queda elegido.
    await expect(page.getByLabel("Lote")).toHaveValue(/.+/);
    await expect(page.getByLabel("Lote").locator("option:checked")).toContainText(batchCode);
    await page.locator('input[type="file"]').setInputFiles(path.join(modelDir!, "referencia-ok.png"));
    await expect(page.getByTestId("veredicto")).toHaveAttribute("data-verdict", "OK", { timeout: 30_000 });

    const registro = page.getByTestId("registro");
    await expect(registro).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
    const rows = await inspectionsOf(inspector.email);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ source: "UPLOAD", batch_code: batchCode });
    expect([...r2.objects.keys()].some((key) => key.endsWith(rows[0].image_key))).toBe(true);

    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);

    await registro.getByRole("link", { name: "Ver detalle" }).click();
    await expect(page).toHaveURL(new RegExp(`/panel/inspecciones/${rows[0].id}$`));
    await expect(page.getByText(batchCode)).toBeVisible();
  });

  test("si la subida falla conserva la captura y el reintento no duplica", async ({ page }) => {
    test.setTimeout(120_000);
    r2.failNextPuts = 1;
    await page.locator('input[type="file"]').setInputFiles(path.join(modelDir!, "referencia-ok.png"));
    await expect(page.getByTestId("veredicto")).toBeVisible({ timeout: 30_000 });

    const registro = page.getByTestId("registro");
    await expect(registro).toHaveAttribute("data-state", "error", { timeout: 20_000 });
    await expect(registro).toContainText("No se pudo subir la foto");
    expect(await inspectionsOf(inspector.email)).toHaveLength(0);

    await registro.getByRole("button", { name: "Reintentar registro" }).click();
    await expect(registro).toHaveAttribute("data-state", "saved", { timeout: 20_000 });
    expect(await inspectionsOf(inspector.email)).toHaveLength(1);
  });
});
