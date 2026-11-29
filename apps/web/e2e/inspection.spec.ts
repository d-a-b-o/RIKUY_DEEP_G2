import path from "node:path";
import { readFileSync } from "node:fs";
import { expect, test } from "./fixtures";
import { hasDatabase } from "./support/accounts";
import { serveModelFixture } from "./support/model";

/**
 * Inspección con el modelo real en el navegador (HU26).
 *
 * Necesita una copia local del bucket de modelos en E2E_MODEL_DIR (con
 * dev/manifest.json y dev/v0.9.0/...) y una imagen de referencia OK en
 * E2E_MODEL_DIR/referencia-ok.png. Las peticiones al bucket se sirven desde esa
 * carpeta, así la prueba no depende de la red. Sin esas variables se omite.
 */
const modelDir = process.env.E2E_MODEL_DIR;
const manifestUrl = process.env.NEXT_PUBLIC_MODEL_MANIFEST_URL;

test.skip(
  !hasDatabase() || !modelDir || !manifestUrl,
  "Necesita DATABASE_URL, E2E_MODEL_DIR y NEXT_PUBLIC_MODEL_MANIFEST_URL.",
);

test(
  "clasifica una pieza OK con el modelo en el navegador",
  { tag: "@regression" },
  async ({ page, signInPage, account }) => {
    test.setTimeout(120_000);
    await serveModelFixture(page, modelDir!, manifestUrl!);

    await signInPage.goto("/panel/inspeccion");
    await signInPage.signIn(account.email, account.password);
    await expect(page).toHaveURL(/\/panel\/inspeccion$/);

    const status = page.getByRole("main").getByRole("status");
    await expect(status).toContainText("Modelo 0.9.0", { timeout: 90_000 });
    await expect(status).toContainText("Provisional");

    await page
      .locator('input[type="file"]')
      .setInputFiles(path.join(modelDir!, "referencia-ok.png"));

    const verdict = page.getByTestId("veredicto");
    await expect(verdict).toHaveAttribute("data-verdict", "OK", {
      timeout: 30_000,
    });
    const manifest = JSON.parse(readFileSync(path.join(modelDir!, new URL(manifestUrl!).pathname), "utf8")) as {
      activeVersion: string;
      versions: { version: string; threshold: number }[];
    };
    const active = manifest.versions.find(({ version }) => version === manifest.activeVersion);
    expect(active).toBeDefined();
    const probability = Number(
      (await page.getByTestId("probabilidad").innerText())
        .replaceAll("%", "")
        .replaceAll(",", ".")
        .trim(),
    );
    expect(probability).toBeGreaterThanOrEqual(0);
    expect(probability).toBeLessThan(active!.threshold * 100);
  },
);
