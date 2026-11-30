# Servidor Windows — estado al 30/11/2026

## API como servicio automático — estado actual

Los tres servicios están **Running / Automatic**: `MotoClubJujuyMediaAPI`,
`MotoClubJujuyCaddy` y `MotoClubJujuyPostgreSQL`. La API usa la cuenta virtual
`NT SERVICE\MotoClubJujuyMediaAPI`, con dependencia de PostgreSQL. Sustituye al
proceso manual anterior y conserva `127.0.0.1:4310`; PostgreSQL permanece en
`127.0.0.1:5432`. No se reiniciaron Caddy ni PostgreSQL ni se desplegó Next.

Configuración efectiva del servicio y de los archivos locales multimedia:

```dotenv
MEDIA_ROOT=C:\MotoClubMedia
MEDIA_PUBLIC_URL=https://media.motoclubjujuy.com.ar
MEDIA_SERVER_URL=https://media.motoclubjujuy.com.ar
MEDIA_ALLOWED_ORIGINS=https://motoclubjujuy.com.ar
```

CORS admite únicamente el origen exacto del sitio principal, sin comodines,
localhost, www ni vistas previas. Los tickets de video siguen ligados al origen
y las cargas de imágenes de servidor a servidor mantienen HMAC. No se rotaron
las claves. Las fotos y referencias anteriores de Cloudinary permanecen intactas.

El contenedor de servicio WinSW 2.14.0 procede de su distribución oficial y se
verificó por SHA-256. Está en `C:\MotoClubData\MediaAPI`, con XML sin secretos,
registros rotativos en `logs` y credenciales cifradas en `config\service.dpapi`.
El cifrado DPAPI tiene alcance de máquina para poder arrancar sin sesión:
la confidencialidad también depende de su ACL, que permite leer ese archivo
solo al servicio, SYSTEM y administradores. Los originales cifrados del usuario
se conservaron. El servicio no lee los archivos `.env` ni el directorio `Private`.

Permisos del servicio: lectura de su código y dependencias; modificación en sus
registros y en `C:\MotoClubMedia`. No puede modificar el código o su configuración
cifrada. Accede a PostgreSQL con la credencial existente de `mcj_runtime`, sin
privilegios de propietario ni de migración.

La verificación única completada se conserva en
`C:\MotoClubData\MediaAPI\verification-result.json` e `installation-result.json`:
HTTPS 200 con certificado válido; CORS autorizado y denegado; rechazo de imagen
sin firma y video sin ticket; subida de una foto firmada y recuperación con el
mismo SHA-256; lectura de PostgreSQL por la API firmada. La foto temporal fue
retirada verificando antes su UUID, etiqueta y hash. No se escribieron registros
de negocio ni se eliminaron archivos previos. No se reinició Windows como prueba.

Control desde PowerShell como administrador:

```powershell
Get-Service MotoClubJujuyMediaAPI,MotoClubJujuyCaddy,MotoClubJujuyPostgreSQL
Stop-Service MotoClubJujuyMediaAPI
Start-Service MotoClubJujuyMediaAPI
```

Los lanzadores previos `start-local.ps1`, `stop-local.ps1` y los de `local-data`
delegan en este servicio cuando existe. No lanzar manualmente `server.mjs` o
`run-local.mjs api` en paralelo. El instalador rechaza servicios duplicados y no
repite la prueba funcional ya iniciada. Si falla antes de confirmar, deshabilita
el servicio nuevo y restaura el proceso/configuración manual anterior.

**Auth incorporado en Windows:** `NEXT_PUBLIC_SUPABASE_URL`,
`NEXT_PUBLIC_SUPABASE_ANON_KEY` y `SUPABASE_SERVICE_ROLE_KEY` se copiaron desde
sus valores originales ingresados en una ventana segura al almacenamiento
DPAPI del servicio. No se generaron ni rotaron claves. MediaAPI fue reiniciado
una vez para cargar esa configuración y quedó Running. Las claves multimedia
y de datos existentes se preservaron.
El 30/11/2026 se verificó una única sesión Garage real: Supabase Auth aceptó
el token existente, PostgreSQL devolvió únicamente la membresía propia y su
estado fue **approved**. La transacción fue de solo lectura; no se actualizaron
registros, identidades ni sesiones productivas. La clave administrativa existente
también fue aceptada mediante una lectura de ese mismo usuario. El token temporal
cifrado fue retirado tras la comprobación; la sesión original del navegador se
conserva. Los resultados están en
`C:\MotoClubData\MediaAPI\auth-integration-result.json` y
`garage-auth-verification.json`.

**Pendiente de Vercel:** `media-server/vercel.variables.example` prepara los
orígenes HTTPS, `DATA_BACKEND`, `DATA_API_URL`, los nombres de los dos secretos
existentes y límites. Los secretos reales no están en esa plantilla. Mantener
`MEDIA_UPLOADS_ENABLED=false` y `MEDIA_VIDEOS_ENABLED=false` hasta autorizar
el corte, publicar y verificar la web. No configurar credenciales PostgreSQL
ni variables de Windows en Vercel. No se enviaron variables ni despliegues.

### Inventario de Vercel para la integración final

La consulta de solo lectura del 30/11/2026 al proyecto existente confirmó que las tres
variables Supabase Auth ya existen en Production como **Sensitive**. Vercel no
devuelve sus valores; no se borraron, convirtieron, reemplazaron ni regeneraron.
La sesión local de la CLI fue renovada con autorización expresa solo para
consultar configuración. Los originales ingresados en la ventana segura se
almacenaron cifrados fuera del repositorio y se incorporaron al servicio.

Faltan estas nueve variables de conexión en Vercel Production, según
`media-server/vercel.pending.json`:

| Variable | Valor preparado |
| --- | --- |
| `DATA_BACKEND` | `postgres` |
| `DATA_API_URL` | `https://media.motoclubjujuy.com.ar` |
| `DATA_API_SECRET` | La clave existente del servicio Windows, por canal seguro |
| `MEDIA_SERVER_URL` | `https://media.motoclubjujuy.com.ar` |
| `MEDIA_PUBLIC_URL` | `https://media.motoclubjujuy.com.ar` |
| `MEDIA_SERVER_SECRET` | La clave multimedia existente, por canal seguro |
| `MEDIA_ALLOWED_ORIGINS` | `https://motoclubjujuy.com.ar` |
| `MEDIA_UPLOADS_ENABLED` | `false` hasta autorizar la publicación |
| `MEDIA_VIDEOS_ENABLED` | `false` hasta autorizar la publicación |

La plantilla contiene únicamente estas nueve variables y comentarios. Los
límites de archivo usan los valores predeterminados coincidentes y no se
duplican en esa plantilla. Supabase Auth, ADMIN y Cloudinary conservan las
variables ya existentes. No agregar credenciales PostgreSQL ni valores reales
de secretos al repositorio. Cambiar estas variables o desplegar la web sigue
fuera de la autorización actual.

La lectura autenticada de Garage utiliza `BEGIN READ ONLY` y no llama a
`ensure_identity()` en consultas `select`: la verificación no crea ni actualiza
referencias de usuarios. Solo se acepta un token real ya existente; nunca se
inicia ni refresca una sesión para la prueba. El acceso a PostgreSQL sigue
sujeto a las políticas RLS y al rol de ejecución.

Fuentes: [WinSW 2.14.0](https://github.com/winsw/winsw/releases/tag/v2.14.0),
[configuración WinSW](https://raw.githubusercontent.com/winsw/winsw/v2.14.0/doc/xmlConfigFile.md),
[alcance DPAPI](https://learn.microsoft.com/en-us/dotnet/api/system.security.cryptography.dataprotectionscope).

## Activación HTTPS anterior

`https://media.motoclubjujuy.com.ar/health` está operativo. El servicio existente
**MotoClubJujuyCaddy** continúa **Running / Automatic** bajo su cuenta virtual,
ahora con `C:\MotoClubData\Caddy\config\Caddyfile.active` cargado para HTTPS.
Se reutilizó `Caddyfile.https`, sin reinstalar ni duplicar servicios.

Resultado de la única comprobación funcional completada:

- DNS A coincidente en Google y Cloudflare: **201.252.169.134**; LAN
  **192.168.1.4**, sin AAAA publicado.
- Certificado público **Let's Encrypt**, nombre correcto, cadena confiable,
  conexión **TLS 1.3**. Válido hasta **25/02/2027 18:07:46 UTC**.
- API multimedia mediante Caddy: **200**, JSON de salud con `ok: true`.
- HTTP externo: **308** hacia HTTPS; HTTPS externo: **200**, ambos contra la
  IP pública correcta, desde nodos fuera de la LAN. Resultados:
  [HTTP](https://check-host.net/check-report/5b36c8fbkdaa),
  [HTTPS](https://check-host.net/check-report/5b36c904kc87).
- PostgreSQL **127.0.0.1:5432** y API **127.0.0.1:4310** conservados. La
  administración de Caddy sigue en **127.0.0.1:2019**.

Reglas Windows habilitadas: `MotoClubJujuy-Caddy-TCP-80` y
`MotoClubJujuy-Caddy-TCP-443`. Permiten entrada únicamente TCP al puerto
correspondiente de **192.168.1.4**, con coincidencia simultánea de
`C:\MotoClubData\Caddy\bin\caddy.exe` y servicio `MotoClubJujuyCaddy`.
No se abrieron 5432, 4310, 3005 ni 2019. No se modificaron otras reglas.

Resultado verificable: `C:\MotoClubData\Caddy\https-activation-result.json`,
`https-functional-result.json` y `https-preflight.json`. Los certificados
persisten en `data`; Caddy administra su renovación mientras el servicio y la
conectividad sigan disponibles. No mover ni mostrar las claves privadas.

La activación guarda una copia del modo de espera en
`config\Caddyfile.standby-85c026081d7e4137a9da2f0172435e7c`. Si durante una
activación no se confirma HTTPS, el procedimiento restaura esa configuración
segura y deshabilita solo las reglas creadas o reactivadas en ese intento.
Si no puede restaurarla, detiene Caddy y bloquea su arranque hasta resolverlo.
No ejecutar nuevamente el verificador sobre esta activación ya confirmada.

Para el servicio actual, `Stop-Service MotoClubJujuyCaddy` y
`Start-Service MotoClubJujuyCaddy` requieren PowerShell elevado. Al iniciarlo
o reiniciar Windows cargará **HTTPS público**, que es ahora la configuración
activa. La instalación inicial que se describe abajo corresponde a otra etapa.

En esa etapa la API aún tenía inicio manual y orígenes locales. Su conversión
a servicio y las comprobaciones actuales figuran al comienzo de este archivo.
La conexión de Vercel y publicación de cambios Next siguen pendientes.

---

## Preparación inicial de Caddy — registro histórico

Caddy **2.11.9** está instalado desde el ZIP oficial, comprobado contra SHA-256
publicado en GitHub y SHA-512 del manifiesto oficial. Servicio Windows
`MotoClubJujuyCaddy`, inicio **Automatic**, cuenta virtual
`NT SERVICE\MotoClubJujuyCaddy`. Se verificó un arranque correcto.

La activación pública se detuvo por requisitos de red pendientes. El servicio
está **Running en modo de espera**: solamente administración en
`127.0.0.1:2019`, sin servidores HTTP/TLS, sin certificados solicitados y sin
escuchas en 80/443. Ese mismo modo seguro se conserva al reiniciar Windows.
PostgreSQL responde en `127.0.0.1:5432`; API en `127.0.0.1:4310`, Next de
desarrollo en `127.0.0.1:3005`. La API sigue con inicio manual bajo la cuenta
Windows que puede descifrar sus credenciales DPAPI; el servicio automático
de Caddy no inicia ni modifica la API.

Archivos instalados en `C:\MotoClubData\Caddy`:

- `bin\caddy.exe`: binario oficial verificado.
- `config\Caddyfile.active`: modo de espera activo, sin sitios públicos.
- `config\Caddyfile.https`: configuración HTTPS preparada, reutilizando el
  `media-server/Caddyfile` existente y su destino `127.0.0.1:4310`.
- `config\validated-*.json` y `logs\validation-*.log`: una validación por
  configuración, sin iniciar la configuración HTTPS.
- `data`: almacenamiento persistente de futuros certificados y claves.
- `logs\caddy.log`: registro rotativo del servicio, sin logs de acceso ni
  volcado de cabeceras o tokens.
- `prepared.json`, `service-result.json`, `installation-result.json` y
  `network-external.json`: resultados de instalación y diagnóstico.

La cuenta del servicio tiene lectura/ejecución de binario y configuración,
modificación exclusivamente en `data` y `logs`, y recorrido del directorio
padre. No recibe acceso a credenciales PostgreSQL, `Private` ni archivos de
`C:\MotoClubMedia`. Caddy únicamente actuará como proxy hacia la API.

Intervenciones pendientes antes de habilitar HTTPS:

1. El DNS público A de `media.motoclubjujuy.com.ar` devuelve **64.29.17.1 y
   216.198.79.65**, no la IP pública actual de esta PC **201.252.169.134**.
   Se necesita un A explícito del subdominio `media` hacia esta última IP,
   conservando la web principal en Vercel. No se detectó AAAA publicado.
   La petición HTTPS al subdominio respondió desde **Vercel, 404
   DEPLOYMENT_NOT_FOUND**.
2. Una comprobación TCP externa por puerto devolvió timeout en **80 y 443**.
   No permite distinguir router, firewall o filtrado del proveedor. No se
   verificaron las reglas internas del router. Comprobar redirección de
   **TCP 80 → 192.168.1.4:80** y **TCP 443 → 192.168.1.4:443**, y conservar
   estable la dirección LAN. No redirigir 5432, 4310, 3005 ni 2019.
   Resultados: [puerto 80](https://check-host.net/check-report/5b351341k6ae),
   [puerto 443](https://check-host.net/check-report/5b351351kaf3).
3. Firewall Windows activo, perfil de red **Public**, entrada predeterminada
   bloqueada. No hay regla específica de Caddy. Se necesita verificar/autorizar
   ese binario para TCP 80/443 en el perfil aplicable. Las reglas de aplicaciones
   empaquetadas no acreditan permiso para Caddy. No se modificó el firewall.
4. Después de resolver la red, comprobar desde otra conexión, activar el
   `Caddyfile.https` validado y obtener el certificado público. Preparar el
   servicio seguro de la API si debe funcionar sin iniciar sesión; no trasladar
   sus credenciales DPAPI a otra cuenta sin un procedimiento autorizado.
   Ajustar entonces `MEDIA_PUBLIC_URL` al origen HTTPS y los orígenes CORS
   autorizados de la web. Hoy siguen configurados para localhost.

Para detener/iniciar **solo el modo actualmente instalado**, desde PowerShell
como administrador: `Stop-Service MotoClubJujuyCaddy` y
`Start-Service MotoClubJujuyCaddy`. No reinstalar el servicio ni ejecutar
`caddy start` en paralelo. El instalador es
`media-server/install-caddy-service.ps1`; debe ejecutarse elevado y rechaza
sobrescribir una configuración activa existente.

La sesión real de Garage queda pendiente: no se dispone de un token de usuario
ya autenticado. No se creó una sesión ni se modificaron datos productivos o Auth.
No se cambiaron DNS, router, firewall, Vercel, Supabase ni Cloudinary. La web
no se publicó y no se repitieron las pruebas de datos importados.

Referencias: [servicio Windows de Caddy](https://caddyserver.com/docs/running#windows-service),
[requisitos de HTTPS automático](https://caddyserver.com/docs/automatic-https),
[versión oficial 2.11.9](https://github.com/caddyserver/caddy/releases/tag/v2.11.9).

---

## Registro de la implementación multimedia inicial

La etapa multimedia inicial preparó la API en `127.0.0.1:4310` y Next en `3005`.
Las notas siguientes describen esa etapa. Para la instalación actual de Caddy,
su servicio automático de espera y los bloqueos de red, consultar el estado
del 27/11/2026 al comienzo de este archivo. Vercel y los datos productivos siguen
sin cambios; la API no tiene arranque automático ni se configuraron respaldos.

## Flujo y permisos

- **Fotos:** ADMIN conserva las cargas de galerías, novedades y configuración;
  Garage conserva Supabase Auth y la aprobación de membresía. Next valida fotos
  y envía JPG/PNG/WebP mediante HMAC-SHA256, hash, nonce y vencimiento. Las fotos
  anteriores conservan literalmente sus URLs de Cloudinary. No hay migración
  automática ni retorno a Cloudinary si falla el servidor local.
- **Videos:** `/admin`, sección **Gestionar videos**. Solo las credenciales ADMIN
  permiten reservar cargas, editar título/descripción/miniatura, publicar, ocultar
  y eliminar. Un token de socio o de la API general no otorga estos permisos.
- Next crea una reserva en `public.media_videos` y emite un permiso firmado de
  30 minutos, limitado a un archivo, tamaño, MIME, video y origen. El navegador
  envía el archivo directamente por `PUT` a la API multimedia. **Los bytes del
  video no atraviesan funciones de Vercel** y la clave compartida no sale al navegador.
- La API escribe por streaming a un temporal, calcula SHA-256, comprueba el
  contenedor MP4/WebM y confirma el archivo. No carga el video entero en RAM.
  El ticket consumido no se reutiliza; las cargas incompletas limpian el temporal.
- Next verifica los archivos y guarda los metadatos/referencias en Supabase.
  No guarda Base64 ni binarios en la base. El manifiesto local contiene solo
  información operativa: tamaño, formato, hash, propietario y visibilidad.
- Nuevos videos y miniaturas nacen privados. `/videos` y la portada muestran
  únicamente filas listas y publicadas. El reproductor HTML5 permite móviles,
  carga diferida y solicitudes Range. No hay reproducción automática.
- Ocultar revoca primero el acceso local, antes de actualizar el catálogo.
  Las secuencias crecientes y el control de versión evitan que una petición
  retrasada vuelva a publicar un video oculto. Videos/miniaturas usan `no-store`;
  un visitante con la URL directa recibe 404 si el video está oculto o eliminado.
  Los bytes ya descargados o almacenados por un visitante no se pueden recuperar.
- Eliminar retira el video del catálogo, revoca permisos pendientes y mueve el
  archivo de video a `trash`. Es una eliminación recuperable: **no libera cuota**.
  Nunca elimina físicamente fotos o miniaturas compartidas. No hay purga automática.

## Datos de Supabase: preparado, pendiente de aplicación

`scripts/supabase-media-videos.sql` crea la tabla, validaciones y políticas RLS.
Aplicarlo primero en un proyecto de desarrollo autorizado. `anon` y `authenticated`
solo pueden leer filas publicadas; no pueden insertar, modificar o borrar. Next
valida ADMIN antes de usar `service_role`, que nunca se expone al navegador.
Si falta la tabla o la configuración, la operación falla con 503: no simula haber
guardado un video ni usa un catálogo JSON alternativo.

Esta PC no tenía credenciales Supabase configuradas. Las pruebas de catálogo
utilizan una base simulada; no constituyen una prueba contra Supabase real.

## Preparación y arranque local

Desde la raíz del proyecto, en PowerShell. La configuración inicial existente se
conserva; el segundo comando agrega únicamente opciones locales faltantes:

```powershell
& 'C:\Program Files\nodejs\node.exe' media-server/setup.mjs
& 'C:\Program Files\nodejs\node.exe' media-server/configure-local.mjs
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\media-server\restrict-permissions.ps1
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\media-server\start-local.ps1
# Detener exclusivamente el proceso iniciado con ese script:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\media-server\stop-local.ps1
# Next local, cuando sea necesario (detener con Ctrl+C):
& 'C:\Program Files\nodejs\node.exe' scripts/run-next.cjs dev -p 3005 -H 127.0.0.1
```

La alternativa en primer plano sigue siendo `media-server\start-local.cmd`.
La excepción `ExecutionPolicy Bypass` corresponde solo al proceso que ejecuta
ese archivo; no cambia la política de ejecución del sistema.
`start-local.ps1` usa una ventana oculta y registra su PID en `.media-runtime.json`;
no programa reinicios ni arranque automático. Logs: `media-local.log` y
`media-local-error.log`. No colocar credenciales o tickets en logs.

El almacenamiento es `C:\MotoClubMedia\files`, `metadata`, `migration` y `trash`,
fuera del repositorio. Los permisos NTFS quedan únicamente para el usuario que
ejecuta la API, SYSTEM y Administradores; los dos archivos de configuración local
también se protegen. El script rechaza enlaces antes de cambiar permisos.
`configure-local.mjs` genera ADMIN local solo si no existe, en
`.env.development.local`; no imprime su contraseña. Consultarla privadamente
desde esa PC para iniciar sesión. Nunca compartir ni versionar esos archivos.

## Límites y configuración

| Variable | Valor local inicial | Dónde |
| --- | --- | --- |
| `MEDIA_ROOT` | `C:\MotoClubMedia` | API |
| `MEDIA_HOST`, `MEDIA_PORT` | `127.0.0.1`, `4310` | API |
| `MEDIA_SERVER_URL` | `http://127.0.0.1:4310` | Next |
| `MEDIA_PUBLIC_URL` | `http://localhost:4310` | API y Next |
| `MEDIA_SERVER_SECRET` | clave compartida existente, no pública | API y Next |
| `MEDIA_QUOTA_BYTES` | `53687091200` (50 GiB) | API |
| `MEDIA_MAX_VIDEO_BYTES` | `536870912` (512 MiB) | API y Next |
| `MEDIA_MAX_PHOTO_BYTES` | `4194304` (4 MiB) | API y Next |
| `MEDIA_MIN_FREE_BYTES` | `1073741824` (1 GiB) | API |
| `MEDIA_MAX_CONCURRENT_UPLOADS` | `4` | API |
| `MEDIA_UPLOAD_TIMEOUT_MS` | `1800000` (30 minutos) | API |
| `MEDIA_ALLOWED_ORIGINS` | `http://localhost:3005,http://127.0.0.1:3005` | API y Next |
| `MEDIA_UPLOADS_ENABLED`, `MEDIA_VIDEOS_ENABLED` | `true` solo en `.env.development.local` | Next |

En producción las dos banderas quedan apagadas por defecto. La cuota es compartida
entre fotos, videos y papelera, se reserva antes de escribir y se reconstruye al
reiniciar. El límite de fotos puede reducirse; las rutas web existentes mantienen
un máximo de 4 MiB. Si se eleva el máximo de video, ajustar también Caddy.
La validación comprueba contenedor y formato; no convierte codecs. Para mayor
compatibilidad utilizar MP4 H.264/AAC o WebM VP8/VP9 con audio compatible.

## Pruebas locales

```powershell
& 'C:\Program Files\nodejs\node.exe' --test tests/media-server.test.mjs tests/video-storage.test.mjs tests/photo-security.test.mjs tests/photo-route-concurrency.test.mjs tests/garage.test.mjs
& 'C:\Program Files\nodejs\node.exe' --env-file=.env.media.local media-server/smoke-local.mjs .media-test-fixtures/flower.mp4
& 'C:\Program Files\nodejs\node.exe' --env-file=.env.media.local media-server/smoke-local.mjs .media-test-fixtures/flower.webm
& 'C:\Program Files\nodejs\node.exe' --env-file=.env.development.local media-server/check-next-local.mjs
```

Los fixtures reales de video de la prueba manual son los ejemplos CC0
[MP4](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.mp4) y
[WebM](https://interactive-examples.mdn.mozilla.net/media/cc0-videos/flower.webm) de MDN.
`smoke-local.mjs` solo admite la API loopback y archivos de hasta 5 MiB. Comprueba
subida/recuperación con SHA-256, Range, rechazo de controles sin firma y bloqueo
al ocultar. Deja las muestras en disco, los videos ocultos y un informe sin
credenciales en `.media-local-check.json`. No contacta Supabase.
Las pruebas automatizadas usan credenciales temporales y un adaptador de base
simulado para recorrer los handlers reales de ADMIN, sin tocar producción.

## HTTPS y acceso desde Vercel: pendiente de habilitación

`media-server/Caddyfile` ya contiene `media.motoclubjujuy.com.ar`, proxy loopback,
las rutas exactas de lectura, fotos, cargas directas y controles firmados. **No
ejecutar Caddy durante esta etapa.** Requiere dominio,
DNS apuntando a una IP pública alcanzable y puertos 80/443 reenviados a la PC.
Con IP dinámica hace falta actualizar el DNS mediante el proveedor existente.
Tras una mudanza hay que restaurar esos reenvíos; bajo CGNAT o puertos bloqueados
esta vía no es alcanzable sin una solución de conectividad adicional. No se
contrató ni configuró ningún proveedor o túnel.

Al habilitarlo, `MEDIA_PUBLIC_URL` debe ser el origen HTTPS estable, idéntico en
ambos archivos de configuración. `MEDIA_SERVER_URL` puede seguir siendo loopback
para Next local; en Vercel deberá ser el origen HTTPS público. Nunca configurar
`localhost` como destino de Vercel. Una URL pública ya registrada debe conservar
su dominio aunque cambie la IP.

El modo HTTP localhost sirve para verificar la API aislada. Garage exige URLs
HTTPS en el esquema actual de Supabase: no se cambió ni relajó ese requisito.
Para probar el flujo completo de Garage hace falta HTTPS válido y una base de
desarrollo autorizada. No se prueban cargas contra la base de producción.

Antes de cualquier publicación futura:

1. Aplicar y probar el SQL en Supabase de desarrollo; comprobar con ADMIN real y
   con un socio/visitante que solo ADMIN puede modificar videos. Probar Garage
   autorizado, galería y novedades, manteniendo las URLs antiguas.
2. Verificar el límite y almacenamiento con un archivo grande, cancelación,
   reintento (nueva reserva), agotamiento de cuota y reinicio de la API. Para una
   carga interrumpida no hay reanudación por bloques: se vuelve a iniciar el archivo.
3. Instalar y validar Caddy sin arrancarlo (`caddy validate --config media-server/Caddyfile`).
   La instalación/validación del ejecutable queda pendiente si no está disponible.
4. Con autorización nueva: habilitar DNS, puertos y certificado; verificar desde
   otra red. Hoy `media.motoclubjujuy.com.ar` no apunta a esta PC. Comprobar IP
   dinámica, HTTPS y, si corresponde, actualización del DNS.
5. Usar `MEDIA_PUBLIC_URL=https://media.motoclubjujuy.com.ar` en API y Next;
   `MEDIA_SERVER_URL` público en Vercel. Incluir los orígenes HTTPS exactos de
   la web en `MEDIA_ALLOWED_ORIGINS` de ambos servidores. Mantener bloqueadas
   las banderas de producción hasta finalizar estas comprobaciones.
6. Revisar las URLs de prueba locales: no trasladar referencias localhost a la
   base productiva. Hacer primero una carga nueva oculta, publicar, reproducir
   en celular, ocultar y comprobar 404 usando la URL directa y una petición Range.

El arranque automático y los respaldos automáticos están expresamente fuera de
esta implementación. La suspensión/energía y los respaldos deberán decidirse
antes de ofrecer disponibilidad permanente.

## Validación realizada el 26/11/2026

- 29 pruebas enfocadas correctas; TypeScript sin errores. Sin build de producción.
- API real: PNG, MP4 de 1.128.375 bytes y WebM de 554.058 bytes recuperados con
  SHA-256 idéntico. Range y rechazo de controles sin firma comprobados.
- Next real: `/admin` y `/videos` responden 200, ADMIN local inicia sesión y sube
  una foto; visitantes, contraseña incorrecta y token de socio no pueden gestionar videos.
- Parada/reinicio manual probado; fotos persistentes y videos aún ocultos tras
  reiniciar. ACL de raíz, subcarpetas y configuraciones verificadas.
- API queda iniciada solo en loopback; Next de prueba quedó detenido. Sin escuchas
  en 80/443. Caddy no se ejecutó y su binario no está instalado en las rutas conocidas.
- Catálogo real: 503 por falta de configuración Supabase de desarrollo. El ciclo
  completo de metadatos se probó con un adaptador simulado, no con Supabase real.
  Falta probar cargas del tamaño máximo y reproducción en un navegador/celular.

## Migración preparada, no ejecutada

Trabajar con una exportación JSON local completa, incluyendo `site_content`
(fotos, eventos, novedades, quienes y settings), `garage_uploads` y
`garage_listings` (también pendientes/ocultos). Puede agruparse así:

```json
{"site_content": [], "garage_uploads": [], "garage_listings": []}
```

La herramienta recorre todos los valores y URLs embebidas. Solo descarga
imágenes HTTPS del cloud indicado en `res.cloudinary.com`, sin seguir redirects
ni aceptar otros hosts. Formatos o referencias no admitidos bloquean el corte.

```powershell
# 1. Inventario offline; no descarga ni cambia el snapshot.
& 'C:\Program Files\nodejs\node.exe' scripts/migrate-cloudinary.mjs --plan .media-migration/export.json --cloud-name TU_CLOUD --out .media-migration/plan.json

# 2. Solo cuando se autorice copiar: descarga, carga a la API y verifica leyendo la copia y su SHA-256.
& 'C:\Program Files\nodejs\node.exe' --env-file=.env.media.local scripts/migrate-cloudinary.mjs --download .media-migration/plan.json

# 3. Tras verificar TODAS las copias: genera otro JSON, sin escribir en Supabase.
& 'C:\Program Files\nodejs\node.exe' --env-file=.env.media.local scripts/migrate-cloudinary.mjs --candidate .media-migration/plan.json --snapshot .media-migration/export.json --out .media-migration/candidato.json
```

El manifiesto conserva URL de origen, rutas de referencia, destino, hash y estado
por imagen. Los reintentos verifican las copias que ya tienen destino. El candidato
mantiene IDs y propietarios; cambia URLs y claves/proveedor asociados. El snapshot
original y Cloudinary permanecen intactos. Antes de aplicarlo se debe comprobar
que las referencias de la base no cambiaron desde la exportación, respetar el orden
de actualización de Garage y sus triggers, y mantener respaldo para reversión.
La aplicación a Supabase no está automatizada ni autorizada en esta fase.

Para eliminar Cloudinary definitivamente: publicar la conectividad HTTPS,
respaldar/restaurar una muestra, copiar y verificar todo el inventario, aplicar
las referencias con control de concurrencia, comprobar que no quedan URLs
Cloudinary activas y recién entonces retirar credenciales y dependencias legadas.
`lib/cloudinary.ts` y el origen permitido de Next se conservan durante la transición.

Referencias técnicas: [HTTP de Node](https://nodejs.org/api/http.html),
[criptografía de Node](https://nodejs.org/api/crypto.html),
[HTTPS automático de Caddy](https://caddyserver.com/docs/automatic-https).
