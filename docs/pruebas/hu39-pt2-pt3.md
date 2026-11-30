# Validación de HU39, PT2 y PT3

## Inspección manual por lote

En `/panel/inspeccion`, selecciona un lote abierto y pulsa **Inspeccionar lote**. Elige o arrastra archivos JPG o PNG de hasta 5 MiB por imagen. Para la cámara, deja el encuadre vacío al iniciar la captura continua y espera el registro de cada pieza antes de colocar la siguiente. Cada sesión admite hasta 100 entradas.

La pantalla distingue las piezas registradas, fallidas y pendientes. Cuando falla la escritura conserva la foto y el identificador de la pieza para reintentar con idempotencia. Los archivos inválidos se pueden retirar. Mientras haya resultados parciales, la pantalla omite la recomendación. Al finalizar, calcula la tasa con los veredictos vigentes de todo el lote guardado, incluido el trabajo de sesiones previas, y recomienda rechazar si la tasa alcanza el umbral de la empresa. La recomendación no cambia el estado del lote.

Los elementos pendientes se conservan mientras está abierta la página. El navegador solicita confirmación antes de recargar o salir con trabajo pendiente. Los registros confirmados permanecen en el historial.

## Reproducción de la validación funcional

Usar una base PostgreSQL desechable y aplicar las migraciones. Preparar `E2E_MODEL_DIR` y `NEXT_PUBLIC_MODEL_MANIFEST_URL` según la [guía HU35](hu35-reproduccion.md). Configurar `E2E_FAKE_R2_PORT` y las variables de almacenamiento para que el servidor apunte al R2 simulado local. Ejecutar en `apps/web`:

```bash
npm run build
node node_modules/@playwright/test/cli.js test e2e/inspection-save.spec.ts --grep 'HU39|RIKDP-212' --workers 1 --reporter=list,html
```

| Escenario | Comprobación |
| --- | --- |
| Lote vacío, JPG y PNG | Estado inicial vacío. TF.js devuelve un veredicto y confianza por imagen válida. |
| Texto, archivo de más de 5 MiB y fallo de subida | Se muestran los motivos, se conserva el resultado parcial y se recupera la pieza pendiente. Los registros confirmados conservan un solo identificador. |
| Captura continua | Una cámara simulada presenta dos piezas separadas por un encuadre vacío. Hay dos registros con origen `CAMERA`. |
| Lote de 50 imágenes sintéticas | Se comparan los contadores de pantalla con cincuenta registros en PostgreSQL y se guarda el resumen. |

Playwright adjunta capturas de estado parcial y móvil, y conserva los veredictos, confianza y conteos en el reporte HTML. Las muestras sintéticas verifican el flujo y no miden la precisión del modelo en producción.

Para reproducir el caso con etiquetas del dataset de fundición, colocar `cast_ok_0_1082.jpeg` y `cast_def_0_1015.jpeg` en la raíz de `E2E_MODEL_DIR`. La prueba registra el resultado del modelo y conserva la etiqueta de origen en el nombre. Las imágenes del dataset se usan localmente.

## Cobertura y alcance de la integración

- Web. `npm test -- --coverage` mide `src/lib` y exige al menos 70 % de líneas. GitHub Actions conserva el informe HTML y JSON.
- ML. `pytest --cov=. --cov-config=.coveragerc --cov-report=term-missing` mide los módulos productivos de `ml/` y excluye las pruebas. El CI de ML no instala TensorFlow, Chromium, Kaggle ni matplotlib (`requirements-ci.txt`). Por eso las funciones que los usan están marcadas con `# sin-cobertura-ci` en su línea `def` y quedan fuera de la medición, igual que los bloques `if __name__ == "__main__"`. Esas funciones son `train`, `evaluate`, `build_model`, los `measure` y `run` de paridad y regresión, `make_tf_dataset`, `download_dataset` y `show_eda`; se ejercitan en `model-regression.yml`, `pt1-parity.yml` y el notebook de entrenamiento. Su código de salida y su reporte sí se prueban sin TensorFlow (`test_cli_contracts.py` y `test_runner_cli.py`). El job de ML falla si la cobertura baja del 80 % (RIKDP-261).
- PT3 local. Las pruebas usan PostgreSQL aislado, una copia local del modelo publicado y R2 simulado. La prueba de migración desde cero se puede reproducir con `npm run db:deploy` seguido de `npm run db:check`. El rollback de la rama dev de Neon y la verificación con R2 real requieren sus entornos correspondientes.

## Ejecución local del 28 de noviembre de 2026

| Suite | Resultado |
| --- | --- |
| Web y PostgreSQL aislado | 560 pruebas aprobadas, 2 omitidas y 91,22 % de líneas cubiertas. |
| ML | 193 pruebas aprobadas y 12 casos de TensorFlow reservados para el flujo HU22. Cobertura de líneas de 60,86 %, medida sobre todo `ml/`, incluidas las funciones que requieren TensorFlow. |
| Esquema desde cero | Prisma aplicó las cuatro migraciones y `db:check` no encontró diferencias. |
| JPG y PNG, datos inválidos y recuperación | TF.js 0.9.0 devolvió Defectuosa con confianza de 83,7 % y 61,7 % en las dos imágenes sintéticas. Una subida falló de forma controlada y quedó registrada tras reintentar. Hubo dos registros únicos. [Resultado parcial](../evidencias/RIKDP-291/resultado-parcial.png) · [Resultado a 360 px](../evidencias/RIKDP-291/lote-completado-360.png) |
| Cámara continua | Dos piezas sintéticas detectadas y registradas una vez cada una con origen `CAMERA`. |
| Lote de 50 imágenes | 50 inferencias en Chromium contra TF.js 0.9.0 y 50 registros únicos en PostgreSQL. Las 50 muestras sintéticas recibieron el veredicto Defectuosa. El resumen mostró 100 % y recomendó rechazar con el umbral de 5 %. |
| Muestras etiquetadas | `cast_ok_0_1082.jpeg` dio OK con 95,7 % de confianza. `cast_def_0_1015.jpeg` dio Defectuosa con 100 %. Se registraron ambas y el resumen mostró una de cada clase. |

## Cobertura de ML del 30 de noviembre de 2026 (RIKDP-261)

| Medición | Resultado |
| --- | --- |
| Todo `ml/`, incluidas las funciones que requieren TensorFlow | 69,5 %. Ni cubriendo cada línea ejecutable sin TensorFlow se llegaría al 80 %: el máximo posible sería 79 %. |
| Código que el CI puede ejecutar, con la exclusión de `.coveragerc` | 94 % (1251 sentencias, 73 sin cubrir). 261 pruebas aprobadas y 12 reservadas para HU22. |
