import { check, fail } from "k6";
import { randomBytes } from "k6/crypto";
import { scenario } from "k6/execution";
import http from "k6/http";
import { Counter, Rate, Trend } from "k6/metrics";

const origin = __ENV.PT5_ORIGIN;
if (!/^http:\/\/(localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(origin)) {
  throw new Error("El perfil PT5 se ejecuta únicamente contra la aplicación local.");
}

const dashboardMs = new Trend("dashboard_ms", true);
const inspectionMs = new Trend("inspection_ms", true);
const dashboardErrors = new Rate("dashboard_errors");
const inspectionErrors = new Rate("inspection_errors");
const dashboardOk = new Counter("dashboard_ok");
const inspectionOk = new Counter("inspection_ok");

export const options = {
  summaryTrendStats: ["avg", "med", "p(95)", "max"],
  scenarios: {
    dashboard: { executor: "constant-arrival-rate", exec: "dashboard", rate: 3, timeUnit: "1s", duration: "30s", preAllocatedVUs: 4 },
    inspection: { executor: "constant-arrival-rate", exec: "inspection", rate: 1, timeUnit: "1s", duration: "30s", preAllocatedVUs: 2 },
  },
  thresholds: {
    dashboard_ms: ["p(95)<2000"],
    dashboard_errors: ["rate==0"],
    inspection_errors: ["rate==0"],
    dashboard_ok: ["count>=90"],
    inspection_ok: ["count>=30"],
    dropped_iterations: ["count==0"],
  },
};

function signIn(email, password) {
  const url = `${origin}/api/auth/sign-in/email`;
  const jar = new http.CookieJar();
  const response = http.post(url, JSON.stringify({ email, password }), {
    jar, redirects: 0, headers: { "Content-Type": "application/json", Origin: origin },
  });
  const cookies = Object.entries(jar.cookiesForURL(url))
    .flatMap(([name, values]) => values.map((value) => `${name}=${value}`));
  if (response.status !== 200 || cookies.length === 0) fail(`Inicio de sesión fallido (HTTP ${response.status})`);
  return cookies.join("; ");
}

export function setup() {
  return {
    dashboardCookie: signIn(__ENV.PT5_DASHBOARD_EMAIL, __ENV.PT5_DASHBOARD_PASSWORD),
    stationCookie: signIn(__ENV.PT5_STATION_EMAIL, __ENV.PT5_STATION_PASSWORD),
  };
}

export function dashboard({ dashboardCookie }) {
  const response = http.get(`${origin}/panel/dashboard`, {
    redirects: 0, timeout: "5s", headers: { Cookie: dashboardCookie },
  });
  const ok = check(response, {
    "dashboard autenticado con al menos 10 000 inspecciones": (r) => {
      if (r.status !== 200 || typeof r.body !== "string" || !r.body.includes('<h2 id="kpi"')) return false;
      const inspected = r.body.match(/>Inspeccionadas<\/span><\/dt><dd[^>]*>([^<]+)<\/dd>/)?.[1];
      return inspected !== undefined && Number(inspected.replace(/\D/g, "")) >= 10_000;
    },
  });
  dashboardMs.add(response.timings.duration);
  dashboardErrors.add(!ok);
  dashboardOk.add(Number(ok));
}

function clientId() {
  const bytes = new Uint8Array(randomBytes(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

export function inspection({ stationCookie }) {
  const id = clientId();
  const item = {
    clientId: id, batchId: __ENV.PT5_BATCH_ID, pieceNumber: scenario.iterationInTest + 1,
    source: "LINE", modelVersion: __ENV.PT5_MODEL_VERSION, predictedVerdict: "OK",
    confidence: 0.93, thresholdApplied: 0.2437, inferenceMs: 180, backend: "WASM",
    warnings: [], capturedAt: new Date().toISOString(),
  };
  const response = http.post(`${origin}/panel/estacion`, JSON.stringify([[item]]), {
    redirects: 0, timeout: "5s",
    headers: {
      Cookie: stationCookie, Origin: origin, "Next-Action": __ENV.PT5_ACTION_ID,
      Accept: "text/x-component", "Content-Type": "text/plain;charset=UTF-8",
    },
  });
  const ok = check(response, {
    "inspección confirmada por la acción": (r) =>
      r.status === 200 && typeof r.body === "string" && r.body.includes(`"clientId":"${id}","ok":true`),
  });
  inspectionMs.add(response.timings.duration);
  inspectionErrors.add(!ok);
  inspectionOk.add(Number(ok));
}

export function handleSummary(data) {
  const names = ["dashboard_ms", "inspection_ms", "dashboard_errors", "inspection_errors",
    "dashboard_ok", "inspection_ok", "dropped_iterations"];
  const metrics = Object.fromEntries(names.filter((name) => data.metrics[name]).map((name) => [name, data.metrics[name]]));
  const report = JSON.stringify({ durationSeconds: 30, metrics }, null, 2);
  return { stdout: `${report}\n`, "test-results/pt5-k6.json": `${report}\n` };
}
