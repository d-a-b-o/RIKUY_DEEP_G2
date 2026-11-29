# Validación de HU39, PT2 y PT3

## Inspección manual por lote

En `/panel/inspeccion`, selecciona un lote abierto y pulsa **Inspeccionar lote**. Elige o arrastra archivos JPG o PNG de hasta 5 MiB por imagen. Para la cámara, deja el encuadre vacío al iniciar la captura continua y espera el registro de cada pieza antes de colocar la siguiente. Cada sesión admite hasta 100 entradas.

La pantalla distingue las piezas registradas, fallidas y pendientes. Cuando falla la escritura conserva la foto y el identificador de la pieza para reintentar con idempotencia. Los archivos inválidos se pueden retirar. Mientras haya resultados parciales, la pantalla omite la recomendación. Al finalizar, calcula la tasa con los veredictos vigentes de todo el lote guardado, incluido el trabajo de sesiones previas, y recomienda rechazar si la tasa alcanza el umbral de la empresa. La recomendación no cambia el estado del lote.

Los elementos pendientes se conservan mientras está abierta la página. El navegador solicita confirmación antes de recargar o salir con trabajo pendiente. Los registros confirmados permanecen en el historial.

## Reproducción de la validación funcional

Usar una base PostgreSQL desechable y aplicar las migraciones. Preparar `E2E_MODEL_DIR` y `NEXT_PUBLIC_MODEL_MANIFEST_URL` según la [guía HU35](hu35-reproduccion.md). Configurar `E2E_FAKE_R2_PORT` y las variables de almacenamiento para que el servidor apunte al R2 simulado local. Ejecutar en `apps/web`:

```bash
npm run build
npm run test:e2e -- e2e/inspection-save.spec.ts --grep 'HU39|RIKDP-212' --workers 1 --reporter=list,html
```

| Escenario | Comprobación |
| --- | --- |
| Lote vacío, JPG y PNG | Estado inicial vacío. TF.js devuelve un veredicto y confianza por imagen válida. |
| Texto, archivo de más de 5 MiB y fallo de subida | Se muestran los motivos, se conserva el resultado parcial y se recupera la pieza pendiente. Los registros confirmados conservan un solo identificador. |
| Captura continua | Una cámara simulada presenta dos piezas separadas por un encuadre vacío. Hay dos registros con origen `CAMERA`. |
| Lote de 50 imágenes sintéticas | Se comparan los contadores de pantalla con cincuenta registros en PostgreSQL y se guarda el resumen. |

Playwright adjunta capturas de estado parcial y móvil, y conserva los veredictos, confianza y conteos en el reporte HTML. Las muestras sintéticas verifican el flujo y no miden la precisión del modelo en producción.

## Cobertura y alcance de la integración

- Web. `npm test -- --coverage` mide `src/lib` y exige al menos 70 % de líneas. GitHub Actions conserva el informe HTML y JSON.
- ML. `pytest --cov=. --cov-config=.coveragerc --cov-report=term-missing` mide los módulos productivos de `ml/`, donde reside el código Python, y excluye las pruebas. GitHub Actions conserva el informe y anota si queda por debajo del 80 %. Esa diferencia mantiene abierto RIKDP-261.
- PT3 local. Las pruebas usan PostgreSQL aislado, una copia local del modelo publicado y R2 simulado. La prueba de migración desde cero se puede reproducir con `npm run db:deploy` seguido de `npm run db:check`. El rollback de la rama dev de Neon y la verificación con R2 real requieren sus entornos correspondientes.
