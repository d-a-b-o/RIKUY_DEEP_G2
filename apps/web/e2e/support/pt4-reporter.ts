import type { FullResult, Reporter, Suite } from "@playwright/test/reporter";

/** Una regresión incompleta no acredita la salida de PT4. */
export default class Pt4Reporter implements Reporter {
  private suite?: Suite;

  onBegin(_config: unknown, suite: Suite) {
    this.suite = suite;
  }

  async onEnd(result: FullResult): Promise<{ status: "failed" } | undefined> {
    const tests = this.suite?.allTests() ?? [];
    const browsers = new Set(tests.map((test) => test.parent.project()?.name));
    const completeMatrix = browsers.has("chromium") && browsers.has("msedge");
    const missing = tests.filter((test) => test.outcome() !== "expected");
    if (!completeMatrix || missing.length || result.status !== "passed") {
      if (!completeMatrix) console.error("PT4 requiere Chromium y Microsoft Edge en la misma ejecución.");
      for (const test of missing) console.error(`PT4: ${test.outcome()} · ${test.titlePath().filter(Boolean).join(" › ")}`);
      return { status: "failed" };
    }
  }
}
