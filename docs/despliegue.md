# Base de datos y despliegue

Cómo poner en marcha la base de datos en Neon y el despliegue automático en Vercel.

Tareas: HU13 (RIKDP-24): RIKDP-110 (Neon), RIKDP-111 (esquema y migración), RIKDP-112 (seed), RIKDP-118 (Vercel) y RIKDP-119 (variables de entorno). Autenticación: HU19 (RIKDP-30).

## Resumen

| Entorno | Web | Base de datos | Cuándo se despliega |
| --- | --- | --- | --- |
| Producción | Vercel, dominio de producción | Neon, rama `main` | Al fusionar en `main` |
| Preview | Vercel, una URL por PR | Neon, rama `dev` (o una rama por PR con la integración de Neon) | En cada push a una PR |
| Desarrollo | `npm run dev` | Neon rama `dev` o PostgreSQL local | En tu equipo |

El repositorio no contiene ningún secreto: las variables se configuran en Vercel por entorno y en `apps/web/.env.local` en local (ignorado por git).

## 1. Neon (RIKDP-110)

1. Entra en [console.neon.tech](https://console.neon.tech) y crea el proyecto **rikuydeep**:
   - PostgreSQL 16.
   - La región disponible más cercana a las plantas.
   - Base de datos `rikuydeep`.
2. El proyecto se crea con la rama **`main`**: será la de producción.
3. En *Branches → Create branch*, crea la rama **`dev`** a partir de `main`. Es la de desarrollo y previews.
4. En cada rama, abre *Connect* y copia dos cadenas de conexión:
   - **Con pooler** (el host contiene `-pooler`): va en `DATABASE_URL`, la usa la aplicación.
   - **Directa** (sin `-pooler`): va en `DIRECT_URL`, la usan las migraciones de Prisma.
5. Aplica las migraciones a cada rama desde `apps/web`:

   ```bash
   DIRECT_URL="<cadena directa de dev>" npm run db:deploy
   ```

   ```bash
   DIRECT_URL="<cadena directa de main>" npm run db:deploy
   ```

6. Carga los datos de demostración **solo en `dev`**:

   ```bash
   DIRECT_URL="<cadena directa de dev>" npm run db:seed
   ```

   El seed se niega a ejecutarse en producción salvo que se fuerce con `ALLOW_PRODUCTION_SEED=true`.

   Con `SEED_DEMO_PASSWORD="<contraseña>"` crea además un usuario por rol para probar el login: `superadmin@`, `admin@`, `inspector@` y `consulta@demo.rikuydeep.test`, todos con esa contraseña.

7. Crea el **superadministrador de producción** con tu correo real (HU23). Desde `apps/web`:

   ```bash
   DIRECT_URL="<cadena directa de main>" npm run create:superadmin
   ```

   Al entrar por primera vez, la app te pedirá activar la **verificación en dos pasos** (HU29): ten a mano una app autenticadora y guarda los códigos de respaldo. Si un día pierdes el móvil y los códigos, `DIRECT_URL="<cadena directa de main>" npm run reset:two-factor` le quita la 2FA a una cuenta para que la vuelva a activar.

   Para la demo piloto (HU49), `npm run demo:uat` crea una planta de prueba completa con histórico y cuentas por rol. Ver [docs/pruebas/uat-guion.md](pruebas/uat-guion.md).

   El script muestra a qué base se va a conectar y pide escribir `SI` antes de escribir nada. Luego pide el nombre, el correo y la contraseña (de 10 a 128 caracteres), que no se muestra en pantalla ni queda en el historial. Usa `DIRECT_URL` antes que `DATABASE_URL`, y lo pasado en la línea de comandos tiene prioridad sobre `.env.local`. Si el correo ya tiene cuenta, no cambia nada. Para cambiar la contraseña después, usa «¿Olvidaste tu contraseña?» en `/ingresar`.

## 2. Vercel (RIKDP-118)

1. En [vercel.com/new](https://vercel.com/new), importa el repositorio `d-a-b-o/RIKUY_DEEP_G2`.
2. Configura el proyecto:

   | Ajuste | Valor |
   | --- | --- |
   | Root Directory | `apps/web` |
   | Framework Preset | Next.js |
   | Build Command | `npm run build:vercel` |
   | Install Command | `npm install` (por defecto) |
   | Node.js Version | 22.x |

   `build:vercel` ejecuta `prisma migrate deploy` antes de `next build`, así cada despliegue aplica las migraciones pendientes a su base de datos. `npm install` genera el cliente de Prisma automáticamente (`postinstall`).

3. Crea las variables de entorno (*Settings → Environment Variables*), cada una en su entorno:

   | Variable | Production | Preview | Development |
   | --- | --- | --- | --- |
   | `DATABASE_URL` | Neon `main` con pooler | Neon `dev` con pooler | Neon `dev` con pooler |
   | `DIRECT_URL` | Neon `main` directa | Neon `dev` directa | Neon `dev` directa |
   | `BETTER_AUTH_SECRET` | Secreto propio | Otro secreto propio | Otro secreto propio |
   | `NEXT_PUBLIC_MODEL_MANIFEST_URL` | URL del manifest en R2 | La misma | La misma |
   | `RESEND_API_KEY` | Clave de producción | Clave de pruebas (opcional) | — |
   | `LEAD_NOTIFICATION_TO` | Correo del equipo comercial | Correo del equipo | — |
   | `LEAD_NOTIFICATION_FROM` | Remitente verificado | `RikuyDeep <onboarding@resend.dev>` | — |
   | `NEXT_PUBLIC_SITE_URL` | Dominio propio, si lo hay | — | — |

   `BETTER_AUTH_SECRET` es **obligatoria**: sin ella el sitio compila, pero el login y `/panel` fallan en producción. Genera un valor distinto para cada entorno con `openssl rand -base64 32`. Si se cambia, se cierran todas las sesiones abiertas.

4. Despliega. Desde ahí:
   - cada PR recibe una **URL de preview** que Vercel comenta en la PR;
   - cada fusión en `main` despliega a **producción**.

### Alternativa recomendada: una base por PR

En vez de compartir la rama `dev` entre todas las previews, la [integración de Neon con Vercel](https://vercel.com/integrations/neon) crea una rama de base de datos por cada preview y configura sola sus variables, `DATABASE_URL` y `DATABASE_URL_UNPOOLED`. Prisma acepta ambas (`prisma.config.ts`), así que no hay que tocar código. Evita que dos PRs con migraciones distintas se pisen en la misma base.

## 3. Modelos de IA en Cloudflare R2

El navegador descarga el modelo TF.js desde un bucket público de R2 ([ADR 0006](adr/0006-manifest-de-modelos.md), [inferencia en el navegador](arquitectura/inferencia-navegador.md)).

| Dato | Valor |
| --- | --- |
| URL pública | `https://bucket.d-a-b-o.dev` (dominio propio conectado al bucket) |
| Manifest oficial | `manifest.json` en la raíz: lo escribe la publicación del notebook tras el quality gate (HU25) |
| Manifest provisional | `dev/manifest.json` con la versión 0.9.0, sin quality gate, para demos y desarrollo |

Configuración del bucket:

1. **Acceso público** por el dominio propio (*Settings → Public access → Custom domains*). `r2.dev` sirve para pruebas pero tiene límites de uso.
2. **CORS** (*Settings → CORS Policy*): solo lectura para cualquier origen. El contenido es público y la escritura la protege el token, así que restringir orígenes solo rompería las previews de Vercel.

   ```json
   [
     {
       "AllowedOrigins": ["*"],
       "AllowedMethods": ["GET", "HEAD"],
       "AllowedHeaders": ["*"],
       "ExposeHeaders": ["ETag", "Content-Length"],
       "MaxAgeSeconds": 86400
     }
   ]
   ```

3. **Sin desafíos de Cloudflare** en ese subdominio. TF.js descarga con `fetch` y no puede resolver un desafío de bots: si el dominio tiene reglas de seguridad, añadir una regla WAF que haga *Skip* para `bucket.d-a-b-o.dev`.
4. **Token de publicación** (*R2 → Manage R2 API Tokens*): permiso *Object Read & Write* solo sobre este bucket. Sus cuatro valores (`R2_ENDPOINT_URL`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_MODELS_BUCKET`) van en los secretos de Colab, nunca en el repositorio ni en Vercel. `R2_ENDPOINT_URL` es `https://<account-id>.r2.cloudflarestorage.com`, sin el nombre del bucket.

Comprobación:

```bash
curl -sI -H "Origin: https://ejemplo.com" https://bucket.d-a-b-o.dev/dev/v0.9.0/model.json
```

Debe responder `200`, `access-control-allow-origin: *` y `cache-control: public, max-age=31536000, immutable`.

En Vercel, `NEXT_PUBLIC_MODEL_MANIFEST_URL` apunta al manifest. Como empieza por `NEXT_PUBLIC_`, se fija al compilar: después de cambiarla hay que volver a desplegar.

### Imágenes de inspección (HU24, RIKDP-150)

Las fotos de las inspecciones van en un bucket **distinto y privado** ([ADR 0005](adr/0005-subida-directa-a-r2.md)). El navegador nunca recibe credenciales: el servidor firma URLs que caducan a los 5 minutos (`src/lib/storage/r2.ts`) y decide la clave del objeto (`companies/{company_id}/inspections/{yyyy}/{mm}/{uuid}.jpg`).

1. **Bucket privado**, sin acceso público ni dominio propio (por ejemplo `rikuy-imagenes` y `rikuy-imagenes-dev`).
2. **CORS** para que el navegador suba la foto con `PUT`. Aquí sí se restringen los orígenes, porque la URL firmada permite escribir:

   ```json
   [
     {
       "AllowedOrigins": ["https://<dominio-de-produccion>", "https://*.vercel.app", "http://localhost:3000"],
       "AllowedMethods": ["PUT", "GET", "HEAD"],
       "AllowedHeaders": ["content-type"],
       "MaxAgeSeconds": 3600
     }
   ]
   ```

3. **Token** con permiso *Object Read & Write* solo sobre el bucket de imágenes. En Vercel, por entorno: `R2_ENDPOINT_URL`, `R2_IMAGES_BUCKET`, `R2_ACCESS_KEY_ID` y `R2_SECRET_ACCESS_KEY`. Es un token distinto del de publicación de modelos, que vive en los secretos de Colab.
4. **Regla de ciclo de vida** opcional para borrar objetos huérfanos (subidos pero nunca registrados), como indica el ADR 0005.

Sin estas variables la app funciona, pero no puede registrar inspecciones que guardan foto: responde `STORAGE_NOT_CONFIGURED`.

## 4. Correo con Resend (avisos de demo, recuperación e invitaciones)

1. Crea una cuenta en [resend.com](https://resend.com) y una API key con permiso de envío.
2. Para enviar desde un dominio propio, verifícalo en *Domains* y usa ese remitente en `AUTH_EMAIL_FROM` y `LEAD_NOTIFICATION_FROM`. Sin dominio, `onboarding@resend.dev` solo puede enviar al correo de la cuenta de Resend, así que la recuperación de contraseña y las invitaciones a otras personas fallan (en los logs: *«domain is not verified»*).

   En producción el dominio es **`d-a-b-o.dev`** (DNS en Cloudflare, región de Resend São Paulo). Resend usa los registros MX y SPF del subdominio `send` y el DKIM `resend._domainkey`; el remitente es `RikuyDeep <cuentas@d-a-b-o.dev>`. La parte antes de `@` puede ser cualquiera y no necesita buzón.

   Para recibir correo en `@d-a-b-o.dev`, Cloudflare **Email Routing** reenvía las direcciones del dominio a la cuenta compartida del equipo (con delegación de Gmail para cada integrante). Sus MX están en la raíz del dominio y no chocan con los de Resend. Para responder como `@d-a-b-o.dev` desde Gmail se usa «Enviar como» con el SMTP de Resend (`smtp.resend.com`, puerto 465, usuario `resend`, contraseña = una API key con acceso solo de envío).
3. Sin `RESEND_API_KEY`, las solicitudes de demo **se guardan igual** en la tabla `lead`; solo se omite el aviso por correo.

## 5. Variables de entorno

Referencia completa con valores de ejemplo en [`apps/web/.env.example`](../apps/web/.env.example).

| Variable | Obligatoria | Para qué |
| --- | --- | --- |
| `DATABASE_URL` | Sí | Conexión de la aplicación (con pooler en Neon) |
| `DIRECT_URL` | Para migraciones y seed | Conexión directa para Prisma Migrate. Si falta, se usa `DATABASE_URL_UNPOOLED` o `DATABASE_URL` |
| `BETTER_AUTH_SECRET` | Sí, en producción | Firma de sesiones y tokens de Better Auth (HU19) |
| `AUTH_EMAIL_FROM` | No | Remitente de la recuperación de contraseña y de las invitaciones (HU23). Si falta, se usa `LEAD_NOTIFICATION_FROM` |
| `SEED_DEMO_PASSWORD` | No | Contraseña de los usuarios de demostración del seed |
| `RESEND_API_KEY` | No | Envío del aviso de nuevos leads y del correo de recuperación de contraseña. Sin ella, en desarrollo el enlace de recuperación se escribe en la consola |
| `LEAD_NOTIFICATION_TO` | Con Resend | Destinatarios del aviso, separados por comas |
| `LEAD_NOTIFICATION_FROM` | No | Remitente del aviso |
| `NEXT_PUBLIC_SITE_URL` | No | URL pública para metadatos y sitemap. En Vercel se deduce del dominio de producción |
| `NEXT_PUBLIC_MODEL_MANIFEST_URL` | Para inspeccionar | URL del manifest de modelos en R2. Sin ella, `/panel/inspeccion` avisa de que falta |

Sin `DATABASE_URL`, la web funciona pero el formulario de demo avisa de que el envío no está activo y no guarda nada.

## 6. Cambiar el esquema

1. Edita `apps/web/prisma/schema.prisma`.
2. Ejecuta `npm run db:migrate -- --name descripcion-del-cambio`: crea la migración en `prisma/migrations/` y la aplica a tu base local.
3. Haz commit del esquema y de la migración juntos.
4. El CI comprueba que la migración se aplica sobre una base vacía (`db:deploy`) y que no quedan cambios sin migrar (`db:check`). Al fusionar, Vercel la aplica en producción.

La migración inicial añade reglas que Prisma no expresa, escritas a mano en SQL: los triggers de inmutabilidad de `inspection` e `inspection_event` (ADR 0004) y las restricciones de integridad. Están cubiertas por `apps/web/prisma/integrity.test.ts`. Prisma no las elimina en migraciones posteriores.

## 7. Comprobación tras el primer despliegue

- [ ] La URL de producción carga la landing.
- [ ] `/robots.txt` y `/sitemap.xml` usan el dominio de producción.
- [ ] Enviar el formulario de demo muestra «Recibimos tu solicitud».
- [ ] El lead aparece en la tabla `lead` de la rama `main` (*Neon → Tables*).
- [ ] Si Resend está configurado, llega el correo de aviso.
- [ ] Una PR nueva recibe su URL de preview.
- [ ] `/ingresar` permite entrar con un usuario creado por el seed (en `dev`) y `/panel` muestra su nombre y rol.
- [ ] «¿Olvidaste tu contraseña?» envía el correo de recuperación (con Resend configurado).
- [ ] `/panel/inspeccion` carga el modelo y clasifica una foto de una pieza.

## 8. Piloto de Azure DevOps · RIKDP-293

Crea un pipeline apuntando a `azure-pipelines.yml`. Los pushes y las PR
dirigidas a `main` ejecutan CI. Las operaciones del piloto se lanzan
manualmente desde `main` o la rama de RIKDP-293. Los comandos de Azure se
ejecutan con una conexión federada, limitada al grupo de recursos del piloto.

### Configuración inicial

**Desde Azure Cloud Shell.** Abre PowerShell y elige la sesión efímera sin
cuenta de almacenamiento. Ejecuta `az account list --query "[].{Nombre:name,Id:id}" -o table`
para identificar la suscripción Azure for Students. El ejemplo usa Central US
(`centralus`). Confirma la cuota de los servicios en esa región antes de desplegar.

```powershell
git clone --single-branch --branch RIKDP-293-migrar-ci-cd-a-azure-pipelines-con-suspension-por https://github.com/d-a-b-o/RIKUY_DEEP_G2.git
Set-Location RIKUY_DEEP_G2
$pilot = @{ SubscriptionId = '<ID de Azure for Students>'; Location = 'centralus' }
./infra/azure/bootstrap.ps1 @pilot -WhatIf
./infra/azure/bootstrap.ps1 @pilot
```

El script crea el grupo etiquetado y una identidad administrada exclusiva
del piloto, registra los proveedores y asigna los permisos del grupo.
La delegación de IAM queda limitada al rol `AcrPull` para identidades de
servicio. Este paso requiere permisos para crear el grupo, registrar
proveedores y asignar roles. Usa los identificadores que imprime para
iniciar en Azure DevOps una conexión ARM de tipo **Managed identity
(manual)** con **Workload identity federation** y nombre `rikuy-azure-pilot`.
Copia el **Issuer** y el **Subject identifier** que muestra la conexión y
completa la federación en la misma sesión de PowerShell:

```powershell
./infra/azure/bootstrap.ps1 @pilot -Issuer '<Issuer>' -Subject '<Subject identifier>'
```

Vuelve a Azure DevOps, verifica y guarda la conexión. Continúa con el
entorno y el grupo de variables de los pasos 3 y 4. El script no crea la
base, el registro de contenedores, Blob ni el entorno Container Apps. Esos
recursos se aprovisionan cuando apruebas `operation=deploy`.

**Configuración manual o reutilización de una identidad existente**

1. En Azure crea un grupo dedicado al piloto y asígnale la etiqueta
   `purpose=rikuy-293-pilot`. Comprueba en la suscripción estudiantil el crédito,
   la región, el SKU de PostgreSQL y las cuotas antes de pasar de `plan` a
   `deploy`. Configura una alerta de presupuesto si la suscripción lo admite.
2. En Azure DevOps crea la conexión Azure Resource Manager `rikuy-azure-pilot`
   con Workload Identity Federation y autoriza este pipeline. Los valores
   `AZURE_CLIENT_ID`, `AZURE_TENANT_ID` y `AZURE_SUBSCRIPTION_ID` del otro
   proyecto son identificadores reutilizables si coinciden con la identidad
   y suscripción elegidas. Si reutilizas la identidad, agrega la credencial
   federada que indique la nueva conexión. La identidad necesita permiso
   de despliegue, creación de la asignación `AcrPull` de la identidad administrada
   y operaciones de datos `AcrPush` y `Storage Blob Data Contributor` dentro
   del grupo piloto. Registra previamente los proveedores Microsoft.App,
   Microsoft.Network, Microsoft.DBforPostgreSQL, Microsoft.ContainerRegistry,
   Microsoft.Storage y Microsoft.ManagedIdentity.
3. Crea el entorno `rikuy-azure-pilot` con un control **Exclusive lock** y el
   grupo de variables del mismo nombre. Autoriza ambos para el pipeline.
   Configura como variables comunes `AZURE_SUBSCRIPTION_ID`, `AZURE_RESOURCE_GROUP`,
   `AZURE_LOCATION`, `AZURE_PREFIX` (por ejemplo, `rikuy293`) y
   `MODEL_SOURCE_URL` (URL HTTPS del manifiesto publicado y aprobado,
   por ejemplo `https://bucket.d-a-b-o.dev/dev/manifest.json`).
4. Marca como secretos `PILOT_POSTGRES_PASSWORD`, `PILOT_BETTER_AUTH_SECRET`
   y `PILOT_DEMO_PASSWORD`. Usa valores exclusivos del piloto. Para validar
   el guardado de fotografías, agrega el endpoint y el nombre de un bucket R2
   de pruebas como `R2_ENDPOINT_URL` y `R2_IMAGES_BUCKET`, y las dos claves
   `R2_ACCESS_KEY_ID` y `R2_SECRET_ACCESS_KEY` como secretos. Autoriza el origen
   del piloto en el CORS de ese bucket.

### Operación y evidencia

- **Plan.** Ejecuta `operation=plan` para inspeccionar el cambio de IaC.
  Estima los costes en la región elegida antes de autorizar el aprovisionamiento.
- **Despliegue.** Ejecuta `operation=deploy` con `pilotCostApproved=true`.
  La identidad federada aprovisiona Bicep, publica una versión aprobada de
  TensorFlow.js en `models/<versión>/` y actualiza `models/manifest.json`
  con ETag. El job de Container Apps aplica Prisma y registra las versiones
  en PostgreSQL privado. La aplicación arranca con la imagen identificada
  por digest. Conserva el identificador del build y el digest para una reversión.
- **Inactividad.** Con `demoMinutes=0` se verifica cero réplicas y reactivación
  por HTTP. Para una demo elige 15 o 30 minutos. El paso final comprueba
  PostgreSQL en `Stopped` incluso si hay un fallo. Ante una interrupción del
  agente, ejecuta `operation=stop` y comprueba el estado en Azure. La web
  requiere iniciar la base para volver a probar funciones de datos.
- **Prueba manual.** Durante la demo, inicia sesión como
  `inspector@demo.rikuydeep.test`, abre Inspección, espera el modelo y guarda
  una inspección con una imagen de prueba si configuraste R2. Adjunta el
  resultado, la ejecución y el estado de PostgreSQL en RIKDP-293.
- **Reversión.** Pasa un `rollbackBuildId` previo desplegado en el mismo
  piloto para usar su digest con el esquema existente. Si hubo una migración
  incompatible, restaura la base desde una copia a un entorno aislado y
  comprueba la compatibilidad antes de cambiar la conexión. Para volver a
  otra versión de TensorFlow.js, ejecuta `deploy` con `modelVersion` presente
  en el catálogo de origen. La versión se activa después de verificar sus
  archivos y el manifiesto.

### Coste y cobertura del piloto

| Servicio | Configuración y consumo en reposo |
| --- | --- |
| Container Apps | Consumption, 0–1 réplicas, sin espacio de Log Analytics creado por el entorno. Las peticiones pueden reactivar la aplicación. App Service y Static Web Apps son alternativas a evaluar por runtime y coste base. |
| PostgreSQL | Burstable B1ms, 32 GB, sin alta disponibilidad. Detenerlo suspende el cómputo. El almacenamiento y las copias pueden consumir crédito. Flexible Server vuelve a arrancar automáticamente a los siete días. |
| ACR, Blob y DNS | ACR Basic, Blob LRS y DNS privado pueden consumir crédito aunque el sitio no reciba visitas. Verifica las cuotas de tu suscripción y, tras conservar los resultados, retira los recursos piloto que ya no necesites. |
| Modelos e imágenes | Blob publica solo los artefactos de modelos aprobados. Las fotos siguen en el bucket privado R2 de pruebas hasta validar un adaptador Blob con SAS y aislamiento por empresa. |
| Correo, monitoreo y ML | Resend, UptimeRobot, DVC y MLflow/DagsHub se evalúan aparte de la migración de CI. No se crean Communication Services, Application Insights ni Azure Machine Learning en este piloto. |

Azure Pipelines ejecuta Gitleaks, SBOM, auditoría npm, Vitest, Playwright de humo
y regresión del modelo. CodeQL, DAST, pip-audit, paridad de navegador y la
alerta UptimeRobot continúan en sus workflows actuales de GitHub. Registra en
Jira la región, SKU, cuota disponible, coste estimado y consumo medido de
cada recurso habilitado. Las alertas de presupuesto sirven para notificar.

[Azure for Students](https://azure.microsoft.com/en-us/free/students) ·
[Costes de Container Apps](https://learn.microsoft.com/azure/container-apps/billing) ·
[Detención de PostgreSQL](https://learn.microsoft.com/en-us/azure/postgresql/configure-maintain/how-to-stop-server) ·
[Conexiones federadas](https://learn.microsoft.com/en-us/azure/devops/pipelines/library/connect-to-azure)
