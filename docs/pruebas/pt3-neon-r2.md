# Verificación de migraciones y trazabilidad PT3

La prueba de RIKDP-113 crea un esquema único, aplica las migraciones del repositorio y comprueba su concordancia con Prisma. Provoca un fallo dentro de una operación atómica de prueba, verifica que el cambio se revirtió y que el dato previo sigue presente, registra el rollback con `prisma migrate resolve` y aplica la versión corregida. El esquema se elimina al finalizar. La migración de prueba se escribe en una copia temporal y no forma parte del historial de migraciones de la aplicación.

La prueba de RIKDP-151 usa el servicio real de inspección y una foto JPEG sintética. Comprueba que registrar sin foto falla, que la subida firmada permite registrar, que el detalle devuelve los mismos bytes y que repetir el registro no duplica la inspección. Verifica la separación entre empresas, la inmutabilidad de la inspección y sus eventos, y una corrección que deja el veredicto original y marca la inspección para reentrenamiento. Solo elimina del bucket el objeto que la prueba generó.

## Ejecución

- En local, ejecutar `node scripts/verify-pt3.mjs --local` desde `apps/web` con `PT3_NEON_DATABASE_URL` apuntando a PostgreSQL aislado en loopback. Para incluir la foto, añadir `--r2` y facilitar un sustituto S3 en loopback que responda a PUT, HEAD, GET y DELETE.
- En GitHub Actions, ejecutar **CI** con `pt3_real` en la rama de trabajo. El entorno `pt3` necesita los secretos `PT3_NEON_DATABASE_URL`, `PT3_R2_ENDPOINT_URL`, `PT3_R2_IMAGES_BUCKET`, `PT3_R2_ACCESS_KEY_ID` y `PT3_R2_SECRET_ACCESS_KEY`. La conexión debe ser directa a Neon dev y el bucket privado debe estar reservado para pruebas. El rol de base necesita crear y eliminar el esquema que genere la prueba. El token R2 debe poder escribir, leer y borrar su objeto de prueba.

## Resultado verificado

En PostgreSQL local se aplicaron las cuatro migraciones, se verificó el rollback y la reaplicación, y la comprobación de Prisma terminó sin diferencias. El caso de foto y trazabilidad pasó contra PostgreSQL y un sustituto HTTP local de R2.

El entorno remoto sigue pendiente de configuración. La ejecución local acredita el comportamiento de la aplicación y el procedimiento, mientras que los tickets de Neon y R2 requieren evidencia de sus servicios de prueba. Si el proyecto cambia de proveedor, el mismo alcance funcional se puede mantener en Jira y verificar contra el PostgreSQL y el almacenamiento del nuevo entorno.
