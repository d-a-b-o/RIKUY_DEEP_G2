import { expect, test } from "./fixtures";
import { createAccount, hasDatabase, type TestAccount } from "./support/accounts";
import { seedInspections, type SeededInspections } from "./support/inspections";

/**
 * PT4 · RIKDP-221 · Búsqueda en el historial y vista de detalle (HU40, HU42).
 *
 * Con 28 inspecciones (más de una página de 25) comprueba la paginación por
 * cursor, los filtros combinados que quedan en la URL, la búsqueda sin
 * resultados y que el detalle muestre los datos y la trazabilidad de la
 * inspección elegida. Las inspecciones no se borran (ADR 0004).
 */
test.describe("Búsqueda en el historial y detalle (RIKDP-221)", () => {
  test.skip(!hasDatabase(), "Necesita DATABASE_URL");

  let inspector: TestAccount;
  let seeded: SeededInspections;

  test.beforeEach(async ({ page, signInPage }) => {
    inspector = await createAccount("INSPECTOR");
    seeded = await seedInspections(inspector.email, 28);
    await signInPage.goto("/panel/inspecciones");
    await signInPage.signIn(inspector.email, inspector.password);
    await expect(page).toHaveURL(/\/panel\/inspecciones$/);
  });

  const rows = (page: import("@playwright/test").Page) =>
    page.getByRole("region", { name: "Inspecciones (se desplaza de lado)" }).getByRole("row");

  test("pagina de 25 en 25 y vuelve a las más recientes", { tag: "@regression" }, async ({ page }) => {
    await expect(rows(page)).toHaveCount(26); // encabezado + 25

    const pagination = page.getByRole("navigation", { name: "Paginación" });
    await pagination.getByRole("link", { name: "Más antiguas" }).click();
    await expect(page).toHaveURL(/cursor=/);
    await expect(rows(page)).toHaveCount(4); // encabezado + 3
    await expect(pagination.getByRole("link", { name: "Más antiguas" })).toHaveCount(0);

    await pagination.getByRole("link", { name: "Más recientes" }).click();
    await expect(page).not.toHaveURL(/cursor=/);
    await expect(rows(page)).toHaveCount(26);
  });

  test("combina filtros, los conserva en la URL y avisa cuando no hay resultados", { tag: "@regression" }, async ({ page }) => {
    await page.getByRole("combobox", { name: "Veredicto" }).selectOption("DEFECTIVE");
    await page.getByRole("combobox", { name: "Lote" }).selectOption({ label: seeded.batchCode });
    await page.getByRole("button", { name: "Filtrar" }).click();
    await expect(page).toHaveURL(/veredicto=DEFECTIVE/);
    await expect(page).toHaveURL(/lote=/);
    await expect(rows(page)).toHaveCount(2); // encabezado + 1
    await expect(rows(page).nth(1)).toContainText("Defectuosa");
    await expect(rows(page).nth(1)).toContainText(seeded.batchCode);

    // Al recargar, los filtros siguen aplicados.
    await page.reload();
    await expect(page.getByRole("combobox", { name: "Veredicto" })).toHaveValue("DEFECTIVE");
    await expect(rows(page)).toHaveCount(2);

    // Un rango de fechas sin inspecciones.
    await page.goto("/panel/inspecciones?desde=2020-01-01&hasta=2020-01-31");
    await expect(page.getByText("No hay inspecciones con estos filtros.")).toBeVisible();
    await expect(rows(page)).toHaveCount(0);
  });

  test("el detalle muestra los datos y la trazabilidad de la fila elegida", { tag: "@regression" }, async ({ page }) => {
    await page.getByRole("combobox", { name: "Veredicto" }).selectOption("DEFECTIVE");
    await page.getByRole("button", { name: "Filtrar" }).click();
    await rows(page).nth(1).getByRole("link", { name: "Ver detalle" }).click();

    await expect(page).toHaveURL(new RegExp(`/panel/inspecciones/${seeded.ids[0]}$`));
    await expect(page.getByRole("heading", { level: 1, name: "Inspección" })).toBeVisible();
    const data = page.locator("section[aria-labelledby=datos]");
    await expect(data).toContainText(seeded.batchCode);
    await expect(data).toContainText(seeded.modelVersion);
    await expect(data).toContainText("Defectuosa");
    await expect(data).toContainText("Turno E2E");

    const trace = page.locator("section[aria-labelledby=trazabilidad]");
    await expect(trace.getByRole("heading", { name: "Trazabilidad" })).toBeVisible();
    await expect(trace.getByRole("listitem")).toHaveCount(1);
    await expect(trace.getByRole("listitem").first()).toContainText("Registrada");
    await expect(trace.getByRole("listitem").first()).toContainText(inspector.name);
  });
});
