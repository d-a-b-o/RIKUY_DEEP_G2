import { expect, test } from "./fixtures";
import { createAccount, hasDatabase } from "./support/accounts";
import { seedBulkInspections } from "./support/inspections";

/**
 * PT5 · RIKDP-205 · El dashboard carga en menos de 2 s con 10.000 inspecciones (HU37).
 *
 * Prueba de sistema: siembra 10.000 inspecciones de la última semana en una
 * empresa nueva y mide, desde el navegador, cuánto tarda /panel/dashboard en
 * mostrar los indicadores. Se mide 3 veces (la primera calienta la conexión) y
 * se exige que la mediana y el peor caso queden por debajo de 2 s.
 *
 * Inserta muchas filas, así que no corre por defecto:
 *   RIKUY_PERF=1 npx playwright test e2e/dashboard-performance.spec.ts
 * Las inspecciones no se borran (ADR 0004): usar una base de pruebas.
 */
const ROWS = Number(process.env.RIKUY_PERF_ROWS ?? 10_000);
const BUDGET_MS = 2_000;

test.describe(`Dashboard con ${ROWS} inspecciones (RIKDP-205)`, () => {
  test.skip(!hasDatabase() || !process.env.RIKUY_PERF, "Necesita DATABASE_URL y RIKUY_PERF=1");
  test.setTimeout(120_000);

  test("muestra los indicadores en menos de 2 s", { tag: "@perf" }, async ({ page, signInPage }, testInfo) => {
    const viewer = await createAccount("VIEWER");
    await seedBulkInspections(viewer.email, ROWS);

    await signInPage.goto("/panel");
    await signInPage.signIn(viewer.email, viewer.password);
    await expect(page).toHaveURL(/\/panel$/);

    const kpis = page.getByRole("region", { name: "Indicadores del período" });
    const times: number[] = [];
    for (let run = 0; run < 4; run++) {
      const start = Date.now();
      await page.goto("/panel/dashboard", { waitUntil: "commit" });
      await expect(kpis.getByRole("definition").first()).toHaveText(ROWS.toLocaleString("es-PE"));
      times.push(Date.now() - start);
    }
    const measured = times.slice(1); // la primera solo calienta
    const sorted = [...measured].sort((a, b) => a - b);
    const median = sorted[Math.floor(sorted.length / 2)];
    const worst = sorted.at(-1)!;
    testInfo.annotations.push({ type: "tiempos (ms)", description: `${times.join(", ")} · mediana ${median} · peor ${worst}` });
    console.log(`RIKDP-205 · ${ROWS} inspecciones · tiempos ${times.join(", ")} ms · mediana ${median} ms · peor ${worst} ms`);

    // La tendencia y el ranking también se dibujan con ese volumen.
    await expect(page.getByRole("img", { name: "Inspecciones por día: OK y defectuosas" })).toBeVisible();
    await expect(page.getByRole("region", { name: "Moldes con más defectuosas" }).getByRole("listitem")).toHaveCount(4);

    expect(median, "mediana").toBeLessThan(BUDGET_MS);
    expect(worst, "peor caso").toBeLessThan(BUDGET_MS);
  });
});
