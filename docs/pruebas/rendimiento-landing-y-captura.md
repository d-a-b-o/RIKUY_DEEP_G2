# Rendimiento: Lighthouse de la landing (RIKDP-109) y captura → veredicto (RIKDP-196)

Mediciones del 2026-11-22 sobre la compilación de producción de `main` (`5b87b7e`), servida en local con `next start`.

## RIKDP-109 · Lighthouse ≥ 90 en la landing

Lighthouse 13.5.0, Chromium sin interfaz, URL `/`, categorías Rendimiento, Accesibilidad, Buenas prácticas y SEO.

| Perfil | Rendimiento | Accesibilidad | Buenas prácticas | SEO |
| --- | --- | --- | --- | --- |
| Móvil (Moto G Power simulado, 4G lento) | **95** | **100** | **100** | **100** |
| Escritorio | **100** | **100** | **100** | **100** |

| Métrica | Móvil | Escritorio |
| --- | --- | --- |
| First Contentful Paint | 0,9 s | 0,3 s |
| Largest Contentful Paint | 2,6 s | 0,6 s |
| Total Blocking Time | 150 ms | 40 ms |
| Cumulative Layout Shift | 0 | 0 |
| Speed Index | 0,9 s | 0,3 s |

**Resultado: cumple** (todas las categorías ≥ 90 en ambos perfiles).

Para repetirlo contra el despliegue real:

```bash
npx lighthouse@13.5.0 https://<dominio-de-produccion>/ --only-categories=performance,accessibility,best-practices,seo --view
```

```bash
npx lighthouse@13.5.0 https://<dominio-de-produccion>/ --preset=desktop --only-categories=performance,accessibility,best-practices,seo --view
```

## RIKDP-196 · Captura → veredicto en < 2 s

Prueba automatizada: `apps/web/e2e/capture-latency.spec.ts`.
- Con el modelo real (v0.9.0, 400×400) ya cargado, mide 10 veces desde el clic en «Inspeccionar» hasta que el veredicto aparece en pantalla.
- Usa la cámara simulada de Chromium.
- Criterio: percentil 95 < 2000 ms. La carga inicial del modelo no entra en esta métrica; es la de HU26.

| Backend | Muestras (ms) | Mediana | p95 |
| --- | --- | --- | --- |
| WebGL (emulado por software, sin GPU) | 1353, 932, 759, 843, 743, 811, 874, 859, 925, 875 | **874 ms** | **1353 ms** |

**Resultado: cumple.**
- El entorno de la medición no tiene GPU y emula WebGL por software. En un equipo de planta con GPU integrada el tiempo será menor.
- La primera muestra es la más lenta, porque compila los shaders.
- Falta confirmarlo en hardware real; se hace en la prueba manual con webcam física (RIKDP-191).

Para repetirla (desde `apps/web`, con la app compilada con `NEXT_PUBLIC_MODEL_MANIFEST_URL`):

```bash
E2E_MODEL_DIR=<carpeta con el manifest y el modelo> npx playwright test e2e/capture-latency.spec.ts
```

## PT5 · Inferencia y perfil de carga

La prueba de Playwright mide 30 capturas por navegador con el modelo listo.
Registra el tiempo de preprocesamiento e inferencia de TF.js y el tiempo desde
el clic hasta el veredicto visible. Calcula el p95 de cada serie por rango más
próximo e incluye la primera captura en ambas. Los límites son 500 y 2000 ms,
respectivamente. Con `UI_EVIDENCE_DIR` se exportan las muestras en JSON.

Para repetir la prueba de carga (RIKDP-247/248/249), prepara una base PostgreSQL
local desechable, configura `DATABASE_URL` y las variables de autenticación
como en `apps/web/.env.example` y fija `NEXT_PUBLIC_SITE_URL=http://localhost:3100`.
Instala [k6](https://grafana.com/docs/k6/latest/set-up/install-k6/)
y, desde `apps/web`, ejecuta:

```bash
npm run db:deploy
npm run build
npm run start -- --port 3100
```

En otra terminal, con la misma `DATABASE_URL`:

```bash
PT5_DISPOSABLE_DB=1 npx tsx scripts/pt5-load.ts
```

En PowerShell, establece primero `$env:PT5_DISPOSABLE_DB = '1'` y ejecuta
`npx tsx scripts/pt5-load.ts`. El runner usa `http://localhost:3100` y el
ejecutable `k6` del PATH. Se pueden configurar con `PT5_BASE_URL` y `K6_BIN`.
Cada ejecución crea una empresa sintética con 10 000 inspecciones. Desecha la
base al terminar las pruebas.

Durante 30 segundos coinciden 3 lecturas de dashboard por segundo y 1
registro de inspección de línea por segundo. El dashboard se mide hasta
recibir la respuesta HTTP con los indicadores. El registro usa una cuenta
técnica autenticada y la misma acción de servidor que la cola de la estación.
Cada registro lleva un veredicto OK sintético, sin foto. Tras k6, el runner
verifica el número de inspecciones y de eventos `CREATED` persistidos.
El resumen queda en `apps/web/test-results/pt5-k6.json`.

### Resultados del 2026-11-29

Compilación de producción en Windows, Intel Core i5-12450H y PostgreSQL local.
Playwright usó WebGL, el modelo v0.9.0 de 400 × 400 y una cámara simulada.

| Navegador | Inferencia p95 | Primera inferencia | Captura a veredicto p95 | Peor carga medida del dashboard |
| --- | ---: | ---: | ---: | ---: |
| Chromium | 490,3 ms | 758,8 ms | 505 ms | 448 ms |
| Edge | 54,7 ms | 511,4 ms | 87 ms | 453 ms |

| Escenario k6 v2.4.0 | p95 HTTP | Éxitos | Throughput efectivo | Errores |
| --- | ---: | ---: | ---: | ---: |
| Dashboard con al menos 10 000 inspecciones | 45,14 ms | 91 | 3,00/s | 0 % |
| Registro de inspección de línea | 49,72 ms | 30 | 0,99/s | 0 % |

k6 no descartó iteraciones. PostgreSQL confirmó 30 inspecciones de línea y
30 eventos `CREATED`. El perfil mide el volumen indicado en local. Las
latencias de despliegue y de subida de fotos a R2 quedan fuera del perfil.

Antes de ampliar el piloto, conviene repetir el perfil en un entorno de
preproducción con la concurrencia y la proporción de piezas defectuosas
esperadas, incluyendo las subidas a almacenamiento. También conviene medir
en los equipos de planta y revisar por separado la primera captura. En esta
ejecución superó 500 ms en ambos navegadores y el p95 de Chromium quedó a
menos de 10 ms del límite.
