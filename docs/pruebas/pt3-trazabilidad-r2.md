# Verificación de trazabilidad PT3 con R2

La prueba de RIKDP-151 usa el servicio real de inspección y una foto JPEG sintética. Comprueba que registrar sin foto falla, que la subida firmada permite registrar, que el detalle devuelve los mismos bytes y que repetir el registro no duplica la inspección. Verifica la separación entre empresas, la inmutabilidad de la inspección y sus eventos, y una corrección que deja el veredicto original y marca la inspección para reentrenamiento. Solo elimina del bucket el objeto que la prueba generó.

## Ejecución

- En local, ejecutar `node scripts/verify-pt3.mjs --local` desde `apps/web` con `PT3_DATABASE_URL` apuntando a PostgreSQL aislado y un sustituto S3 en loopback que responda a PUT, HEAD, GET y DELETE.
- En GitHub Actions, ejecutar **CI** con `pt3_real` en la rama de trabajo. El entorno `pt3` necesita los secretos `PT3_DATABASE_URL`, `PT3_R2_ENDPOINT_URL`, `PT3_R2_IMAGES_BUCKET`, `PT3_R2_ACCESS_KEY_ID` y `PT3_R2_SECRET_ACCESS_KEY`. La conexión debe ser directa a PostgreSQL de prueba y el bucket privado debe estar reservado para pruebas. El rol de base necesita crear y eliminar el esquema que genere la prueba. El token R2 debe poder escribir, leer y borrar su objeto de prueba.

## Resultado verificado

La prueba de foto y trazabilidad pasó contra PostgreSQL y un sustituto HTTP local de R2.

El entorno remoto sigue pendiente de configuración. RIKDP-151 requiere evidencia con R2 real.
