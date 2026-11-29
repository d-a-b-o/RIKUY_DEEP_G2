import fs from "node:fs";
import path from "node:path";
import { expect, test } from "./fixtures";
import { hasDatabase } from "./support/accounts";
import { serveModelFixture } from "./support/model";
import { fakeCameraArgs } from "./support/fake-camera";

/**
 * RIKDP-196 y RIKDP-159 · Latencia de captura a veredicto e inferencia TF.js.
 *
 * Con el modelo real ya cargado, se mide desde el clic en «Inspeccionar»
 * hasta que el veredicto está visible, 30 veces con la cámara simulada de
 * Chromium. El criterio es el percentil 95 < 2000 ms. La carga inicial del
 * modelo se mide aparte (HU26) y no forma parte de esta métrica.
 */

const modelDir = process.env.E2E_MODEL_DIR;
const manifestUrl = process.env.NEXT_PUBLIC_MODEL_MANIFEST_URL;
const SAMPLES = 30;
const LIMIT_MS = 2000;
const INFERENCE_LIMIT_MS = 500;
const backendPattern = /^(WebGL|WebAssembly|CPU)(?: \(.*\))?$/;

function percentile95(samples: number[]) {
  return [...samples].sort((a, b) => a - b)[Math.ceil(0.95 * samples.length) - 1];
}

test.use({
  launchOptions: {
    args: fakeCameraArgs(),
    ...(process.env.PLAYWRIGHT_CHROMIUM_PATH ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM_PATH } : {}),
  },
});

test.describe("Captura → veredicto (RIKDP-196)", { tag: ["@ui", "@regression"] }, () => {
  test.skip(!hasDatabase() || !modelDir || !manifestUrl, "Necesita PostgreSQL y una copia de prueba del modelo real.");

  test("p95 de captura a veredicto < 2 s y de inferencia < 500 ms (RIKDP-159)", async ({ page, signInPage, account }, testInfo) => {
    test.setTimeout(180_000);
    await serveModelFixture(page, modelDir!, manifestUrl!);
    await signInPage.goto("/panel/inspeccion");
    await signInPage.signIn(account.email, account.password);
    const modelStatus = page.getByRole("region", { name: "Estado del modelo" }).getByRole("status");
    const backendLabel = modelStatus.getByText(backendPattern);
    await expect(backendLabel).toBeVisible({ timeout: 90_000 });
    const backend = (await backendLabel.innerText()).match(backendPattern)![1];

    await page.getByRole("button", { name: "Cámara", exact: true }).click();
    const video = page.getByLabel("Vista de la cámara");
    await expect.poll(() => video.evaluate((v) => (v as HTMLVideoElement).videoWidth > 0)).toBe(true);
    const capture = page.getByRole("button", { name: "Inspeccionar", exact: true });

    const times: number[] = [];
    const inferenceTimes: number[] = [];
    for (let i = 0; i < SAMPLES; i += 1) {
      await expect(capture).toBeEnabled();
      const elapsed = await page.evaluate(async () => {
        const button = [...document.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Inspeccionar")!;
        const previous = document.querySelector('[data-testid="veredicto"]');
        const start = performance.now();
        button.click();
        return new Promise<number>((resolve, reject) => {
          const deadline = setTimeout(() => reject(new Error("sin veredicto en 10 s")), 10_000);
          const check = () => {
            const verdict = document.querySelector('[data-testid="veredicto"]');
            if (verdict && verdict !== previous && verdict.isConnected) {
              clearTimeout(deadline);
              resolve(performance.now() - start);
            } else requestAnimationFrame(check);
          };
          requestAnimationFrame(check);
        });
      });
      times.push(Math.round(elapsed));
      const inference = await page.getByTestId("inference-ms").getAttribute("value");
      expect(inference).not.toBeNull();
      const milliseconds = Number(inference);
      expect(milliseconds).toBeGreaterThan(0);
      inferenceTimes.push(milliseconds);
    }

    const sorted = [...times].sort((x, y) => x - y);
    const p95 = percentile95(times);
    const median = sorted[Math.floor(sorted.length / 2)];
    const summary = { backend, samples: times, medianMs: median, p95Ms: p95, limitMs: LIMIT_MS };
    const inference = {
      backend,
      samples: inferenceTimes,
      firstMs: inferenceTimes[0],
      p95Ms: percentile95(inferenceTimes),
      limitMs: INFERENCE_LIMIT_MS,
    };
    await testInfo.attach("captura-veredicto.json", { body: JSON.stringify(summary, null, 2), contentType: "application/json" });
    await testInfo.attach("inferencia.json", { body: JSON.stringify(inference, null, 2), contentType: "application/json" });
    const evidence = process.env.UI_EVIDENCE_DIR;
    if (evidence) {
      fs.mkdirSync(evidence, { recursive: true });
      const suffix = testInfo.project.name === "chromium" ? "" : `-${testInfo.project.name}`;
      fs.writeFileSync(path.join(evidence, `rikdp-196-captura-veredicto${suffix}.json`), JSON.stringify(summary, null, 2));
      fs.writeFileSync(path.join(evidence, `rikdp-159-inferencia${suffix}.json`), JSON.stringify(inference, null, 2));
    }
    expect.soft(p95, `captura a veredicto: ${times.join(", ")} ms`).toBeLessThan(LIMIT_MS);
    expect(inference.p95Ms, `inferencia: ${inferenceTimes.join(", ")} ms`).toBeLessThan(INFERENCE_LIMIT_MS);
  });
});
