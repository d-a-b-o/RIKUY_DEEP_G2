import path from "node:path";
import { existsSync } from "node:fs";
import { randomUUID } from "node:crypto";
import AxeBuilder from "@axe-core/playwright";
import { Client } from "pg";
import type { Page } from "@playwright/test";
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
const baseURL = process.env.PLAYWRIGHT_BASE_URL;
const preview = Boolean(baseURL && !["127.0.0.1", "localhost", "[::1]"].includes(new URL(baseURL).hostname));
const hasStorage = preview ? process.env.E2E_REAL_R2 === "1" : Boolean(r2Port);

async function failNextUpload(page: Page, mock?: FakeR2) {
  if (mock) {
    mock.failNextPuts = 1;
    return;
  }
  let pending = true;
  await page.route((url) => url.searchParams.has("X-Amz-Signature"), async (route) => {
    if (!pending || route.request().method() !== "PUT") return route.fallback();
    pending = false;
    await route.fulfill({ status: 503, headers: { "access-control-allow-origin": "*" } });
  });
}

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
    !hasDatabase() || !modelDir || !manifestUrl || !hasStorage,
    "Necesita base y modelo de prueba, y E2E_FAKE_R2_PORT en local o E2E_REAL_R2=1 en preview.",
  );
  test.describe.configure({ mode: "serial" });

  let r2: FakeR2 | undefined;
  let inspector: TestAccount;
  let batchCode: string;

  test.beforeAll(async () => {
    if (!preview) r2 = await startFakeR2(r2Port);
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
    if (r2) expect([...r2.objects.keys()].some((key) => key.endsWith(rows[0].image_key))).toBe(true);

    const axe = await new AxeBuilder({ page }).withTags(["wcag2a", "wcag2aa", "wcag21aa", "wcag22aa"]).analyze();
    expect(axe.violations.map(({ id, nodes }) => ({ id, targets: nodes.map((node) => node.target) }))).toEqual([]);

    await registro.getByRole("link", { name: "Ver detalle" }).click();
    await expect(page).toHaveURL(new RegExp(`/panel/inspecciones/${rows[0].id}$`));
    await expect(page.getByText(batchCode)).toBeVisible();
    if (preview) {
      const photo = page.getByRole("img", { name: /^Pieza .+ inspeccionada el / });
      await expect.poll(() => photo.evaluate((element) => {
        const image = element as HTMLImageElement;
        return image.complete && image.naturalWidth > 0;
      })).toBe(true);
    }
  });

  test("si la subida falla conserva la captura y el reintento no duplica", async ({ page }) => {
    test.setTimeout(120_000);
    await failNextUpload(page, r2);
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

  test("HU39 valida muestras, conserva resultados parciales y recupera solo lo fallido", { tag: "@regression" }, async ({ page }, testInfo) => {
    test.setTimeout(120_000);
    await page.getByRole("button", { name: "Inspeccionar lote" }).click();
    const summary = page.getByRole("status", { name: "Resumen del lote" });
    await expect(summary).toContainText("Lote sin piezas");
    const samples = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 400;
      const context = canvas.getContext("2d")!;
      context.fillStyle = "#202a31";
      context.fillRect(0, 0, 400, 400);
      context.fillStyle = "#bcc2c4";
      context.beginPath();
      context.arc(200, 200, 150, 0, Math.PI * 2);
      context.fill();
      const jpeg = canvas.toDataURL("image/jpeg").split(",")[1];
      context.fillStyle = "#101315";
      context.fillRect(130, 90, 80, 165);
      const png = canvas.toDataURL("image/png").split(",")[1];
      return { jpeg, png };
    });
    await failNextUpload(page, r2);
    await page.locator('input[type="file"]').setInputFiles([
      { name: "pieza-a.jpg", mimeType: "image/jpeg", buffer: Buffer.from(samples.jpeg, "base64") },
      { name: "pieza-b.png", mimeType: "image/png", buffer: Buffer.from(samples.png, "base64") },
      { name: "invalido.txt", mimeType: "text/plain", buffer: Buffer.from("fixture") },
      { name: "grande.png", mimeType: "image/png", buffer: Buffer.alloc(5 * 1024 * 1024 + 1) },
    ]);
    await expect(summary).toContainText("Registradas: 1", { timeout: 45_000 });
    await expect(summary).toContainText("Fallidas: 3");
    const pieces = page.getByRole("list", { name: "Piezas del lote" });
    await expect(pieces).toContainText("No se pudo subir la foto");
    await expect(pieces).toContainText("no es una imagen JPG o PNG");
    await expect(pieces).toContainText("límite de 5 MB");
    await expect(summary).toContainText("Resultado parcial");
    await testInfo.attach("resultado-parcial", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
    await page.getByRole("button", { name: "Retirar archivos inválidos" }).click();
    await page.getByRole("button", { name: "Reintentar piezas fallidas" }).click();
    await expect(summary).toContainText("Registradas: 2", { timeout: 30_000 });
    await expect(summary).toContainText("Fallidas: 0");
    await expect(summary).toContainText("Recomendación:");
    await expect(pieces.getByRole("link", { name: "Inspección registrada" })).toHaveCount(2);
    expect(await inspectionsOf(inspector.email)).toHaveLength(2);
    await testInfo.attach("veredictos-y-resumen", { body: await pieces.innerText() + "\n" + await summary.innerText(), contentType: "text/plain" });
    await page.setViewportSize({ width: 360, height: 900 });
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360);
    await testInfo.attach("lote-completado-360", { body: await page.screenshot({ fullPage: true }), contentType: "image/png" });
  });

  test("HU39 detecta dos piezas sucesivas con la cámara continua", async ({ page }) => {
    test.setTimeout(120_000);
    await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 400;
      const context = canvas.getContext("2d")!;
      window.addEventListener("rikuy-test-piece", (event) => {
        context.fillStyle = (event as CustomEvent<string>).detail;
        context.fillRect(0, 0, 400, 400);
      });
      context.fillStyle = "#000";
      context.fillRect(0, 0, 400, 400);
      const stream = canvas.captureStream(20);
      navigator.mediaDevices.getUserMedia = async () => stream;
    });
    await page.getByRole("button", { name: "Inspeccionar lote" }).click();
    await page.getByRole("button", { name: "Abrir cámara del lote" }).click();
    await expect(page.getByText("Cámara lista para capturar.")).toBeVisible();
    await page.getByRole("button", { name: "Iniciar captura continua" }).click();
    const summary = page.getByRole("status", { name: "Resumen del lote" });
    const display = (detail: string) => page.evaluate((color) =>
      window.dispatchEvent(new CustomEvent("rikuy-test-piece", { detail: color })), detail);
    await expect(summary).toContainText("Captura continua activa");
    // El detector toma un fotograma vacío de referencia y requiere varios estables.
    await page.waitForTimeout(600);
    await display("#e9e9e9");
    await expect(summary).toContainText("Registradas: 1", { timeout: 30_000 });
    await display("#000");
    await page.waitForTimeout(900);
    await display("#aaa");
    await expect(summary).toContainText("Registradas: 2", { timeout: 30_000 });
    await page.getByRole("button", { name: "Detener captura continua" }).click();
    await expect(summary).toContainText("Recomendación:");
    expect((await inspectionsOf(inspector.email)).map((row) => row.source)).toEqual(["CAMERA", "CAMERA"]);
  });

  test("RIKDP-212 analiza 50 imágenes y muestra el resumen persistido", async ({ page }, testInfo) => {
    test.setTimeout(360_000);
    await page.getByRole("button", { name: "Inspeccionar lote" }).click();
    const images = await page.evaluate(() => {
      const canvas = document.createElement("canvas");
      canvas.width = canvas.height = 400;
      const context = canvas.getContext("2d")!;
      return Array.from({ length: 50 }, (_, index) => {
        context.fillStyle = index % 2 ? "#c7c9c9" : "#a9adae";
        context.fillRect(0, 0, 400, 400);
        context.fillStyle = index % 2 ? "#363c3e" : "#adb3b4";
        context.fillRect(index * 5, 120, 60, 80);
        return canvas.toDataURL("image/jpeg").split(",")[1];
      });
    });
    await page.locator('input[type="file"]').setInputFiles(images.map((image, index) =>
      ({ name: `muestra-${index + 1}.jpg`, mimeType: "image/jpeg", buffer: Buffer.from(image, "base64") })));
    const summary = page.getByRole("status", { name: "Resumen del lote" });
    await expect(summary).toContainText("Registradas: 50", { timeout: 300_000 });
    await expect(summary).toContainText("Fallidas: 0");
    await expect(summary).toContainText("Recomendación:");
    expect(await inspectionsOf(inspector.email)).toHaveLength(50);
    await testInfo.attach("resumen-50-imagenes", { body: await summary.innerText(), contentType: "text/plain" });
  });

  test("HU39 registra el veredicto de una muestra OK y una defectuosa etiquetadas", async ({ page }, testInfo) => {
    const samples = ["cast_ok_0_1082.jpeg", "cast_def_0_1015.jpeg"].map((file) => path.join(modelDir!, file));
    test.skip(!samples.every(existsSync), "El fixture autorizado no contiene las dos muestras etiquetadas.");
    test.setTimeout(120_000);
    await page.getByRole("button", { name: "Inspeccionar lote" }).click();
    const input = page.locator('input[type="file"]');
    await expect(input).toBeEnabled();
    await input.setInputFiles(samples);
    const summary = page.getByRole("status", { name: "Resumen del lote" });
    await expect(summary).toContainText("Registradas: 2", { timeout: 40_000 });
    await expect(summary).toContainText("Fallidas: 0");
    const pieces = page.getByRole("list", { name: "Piezas del lote" });
    for (const file of samples) {
      const row = pieces.getByRole("listitem").filter({ hasText: path.basename(file) });
      await expect(row).toContainText(/(OK|Defectuosa) · Confianza/);
    }
    expect(await inspectionsOf(inspector.email)).toHaveLength(2);
    await testInfo.attach("muestras-etiquetadas", { body: await pieces.innerText() + "\n" + await summary.innerText(), contentType: "text/plain" });
  });
});
