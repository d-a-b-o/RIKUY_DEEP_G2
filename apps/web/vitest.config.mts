import { fileURLToPath } from "node:url";
import { config } from "dotenv";
import { defineConfig } from "vitest/config";

// Las pruebas de integración usan DATABASE_URL de .env.local (en local) o del entorno (CI).
config({ path: [".env.local", ".env"], quiet: true });

export default defineConfig({
  resolve: {
    alias: {
      "@": fileURLToPath(new URL("./src", import.meta.url)),
      "server-only": fileURLToPath(new URL("./src/test/server-only-stub.ts", import.meta.url)),
    },
  },
  test: {
    exclude: ["**/node_modules/**", "**/.next/**", "src/generated/**", "e2e/**"],
    // Las pruebas de integración comparten la base de datos.
    fileParallelism: false,
    // RIKDP-261 · Cobertura de la lógica de la web (npm run test:coverage).
    // Se mide src/lib y el proxy; la interfaz (componentes y páginas) la cubren
    // las pruebas de Playwright. El CI falla si baja del 70 %.
    coverage: {
      provider: "v8",
      include: ["src/lib/**/*.ts", "src/proxy.ts"],
      exclude: ["**/*.test.ts", "src/generated/**"],
      reporter: ["text-summary", "json-summary", "html"],
      reportsDirectory: "coverage",
      thresholds: { statements: 70, branches: 70, functions: 70, lines: 70 },
    },
  },
});
