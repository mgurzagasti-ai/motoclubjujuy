# PostgreSQL local — conexión de la aplicación

La aplicación local puede usar los 13 registros importados mediante la API Windows.
No se cambió el entorno de Vercel ni se implementó autenticación propia.

## Selector y seguridad

`DATA_BACKEND=supabase|postgres` se resuelve exclusivamente en el servidor Next.
Por defecto conserva `supabase`; no hay conmutación automática ante errores ni
escrituras simultáneas. Con `postgres`, Next envía consultas estructuradas y
firmadas a `/v1/data`. Solo Windows conoce la credencial `mcj_runtime` y conecta
con `127.0.0.1:5432`. El navegador usa rutas Next del mismo origen.

Supabase sigue validando sesiones mediante `auth.getUser(token)`. Windows repite
esa validación antes de establecer identidad por transacción. RLS y los triggers
de propiedad, membresías y límites siguen activos. `user_metadata` no otorga roles.
Las consultas públicas usan la vista sin borradores; ADMIN lee el contenido completo
por `/api/admin/content`, con sus controles de credenciales anteriores.

`002-api-context.sql` conserva ese ADMIN: Next verifica sus controles y firma el
contexto. Windows comprueba firma, vencimiento y nonce antes de establecer
`app.trusted_admin` solo en esa transacción. RLS consulta ese contexto además de
los roles Auth locales. No se inventan UUID, asignan roles a socios ni usa el
propietario para ejecutar la aplicación. Las aprobaciones consultan Supabase Auth
para comprobar correo y bloqueo, sin modificar Auth.

La clave HMAC queda cifrada con DPAPI para la cuenta Windows actual en
`C:\MotoClubData\Private\data-api-secret.dpapi`. Los lanzadores la inyectan en
memoria; no la escriben en argumentos ni en archivos del repositorio. La web no
recibe la contraseña PostgreSQL. Los videos siguen usando tickets de carga directa
a Windows; las URLs anteriores de Cloudinary se conservan.

## Inicio, parada y rollback de la conexión

Inicio manual, sin arranque automático:

```powershell
.\local-data\start-app-local.ps1 -Component Api
.\local-data\start-app-local.ps1 -Component Web -Backend postgres
```

API en `127.0.0.1:4310` y Next en `127.0.0.1:3005`. Los lanzadores rechazan puertos
ocupados. `activate-data-local.ps1` puede sustituir una API multimedia anterior
solo después de comprobar su PID y procedencia. No se publica Caddy.

```powershell
.\local-data\stop-app-local.ps1 -Component Web
.\local-data\stop-app-local.ps1 -Component Api
```

Para volver a Supabase, detener Web y reiniciar con `-Backend supabase`. No hace
falta revertir datos ni detener PostgreSQL. El selector no sincroniza cambios:
antes de un rollback después de escrituras reales deben conciliarse ambas bases.
La función RLS anterior queda guardada en
`C:\MotoClubData\Private\002-api-context-rollback.sql`, para retirar el adaptador
si fuera necesario después de detener Web.

La validación única queda en
`C:\MotoClubData\Private\data-backend-validation.json`: API firmada, lectura y
escritura ADMIN con rollback, solicitudes no autorizadas denegadas y RLS de los
tres UUID reales. No fabrica sesiones Auth. Compara antes/después las nueve tablas,
las identidades y los roles privados. No ejecutar el antiguo `validate.mjs` sobre
esta base: corresponde exclusivamente a la instalación vacía.

Pendientes para publicar: prueba con una sesión Garage real desde el navegador,
HTTPS y conectividad de la API Windows para Vercel, configuración del origen y
secreto solo en el servidor Next y un corte de escrituras para evitar divergencia.
Caddy está preparado pero detenido. No se cambiaron producción, Vercel, DNS,
router, firewall, Cloudinary ni Supabase Auth.

## Referencia de instalación inicial

## Instalación y configuración efectiva

| Elemento | Configuración |
| --- | --- |
| Servidor | PostgreSQL **18.7**, Windows x64, binarios oficiales de EDB |
| Origen | `https://get.enterprisedb.com/postgresql/postgresql-18.7-2-windows-x64-binaries.zip` |
| Integridad | SHA-256 comparado con el archivo `.sha256` oficial antes de extraer |
| Binarios | `C:\MotoClubData\Tools\PostgreSQL18\pgsql\bin` |
| Datos persistentes | `C:\MotoClubData\PostgreSQL` |
| Base | `motoclubjujuy` |
| Escucha | **Únicamente `127.0.0.1:5432`**, sin LAN ni IPv6 |
| Autenticación SQL | SCRAM-SHA-256; HBA limita base y roles; sin reglas `trust` |
| Codificación / locale / zona | UTF-8 / `C` / UTC |
| Logs privados | `C:\MotoClubData\Logs\PostgreSQL` |
| Opciones propias | `C:\MotoClubData\PostgreSQL\motoclub-local.conf` |
| Credenciales | DPAPI en `C:\MotoClubData\Private\*.credential.xml` |
| Manifiestos sin contraseñas | `C:\MotoClubData\installation.json` y `postgres-local.json` |
| Operación actual | Servicio Windows **`MotoClubJujuyPostgreSQL`**, inicio **automático**, sin requerir inicio de sesión |

No se cambió PATH ni la política de ejecución global de PowerShell. Los archivos
de instalación, datos y credenciales se encuentran fuera del repositorio. La raíz
NTFS se restringió a la cuenta instaladora, SYSTEM y Administradores. El servicio
tiene permisos adicionales de lectura en binarios y modificación en datos/logs,
sin acceso adicional a `Private` o `Downloads`. `initdb`
también ajustó los permisos del cluster. No se configuraron respaldos automáticos.

Las credenciales DPAPI solo pueden descifrarse con la misma cuenta de Windows en
esta PC. No se imprimen, no se pasan como argumentos ni se agregan a `.env.local`,
`.env.development.local` o Vercel. No copiar los XML a la aplicación pública.

## Roles

| Rol | Finalidad y límites |
| --- | --- |
| `mcj_runtime` | Ejecución. Sin superusuario, creación de bases/roles, replicación, `BYPASSRLS`, DDL, tablas privadas o pertenencia a `mcj_owner`. Operaciones limitadas por tabla, columna y RLS. |
| `mcj_migration` | DDL/importaciones locales futuras. Sin privilegios globales; debe ejecutar explícitamente `SET ROLE mcj_owner`. No hereda automáticamente ese rol y no puede delegarlo. |
| `mcj_owner` | Propietario del esquema y base, **NOLOGIN**. Las funciones internas poseen permisos acotados y `search_path` fijo. |
| `mcj_bootstrap` | Administración inicial del cluster. Es superusuario de PostgreSQL, con credencial separada y acceso HBA solo por loopback. No se usa en el adaptador ni en rutas web. |

El adaptador admite exclusivamente `mcj_runtime` en la base y dirección indicadas.
El límite de conexiones es 8 para ejecución y 2 para migración; el pool del
adaptador usa como máximo 4 conexiones. El usuario de ejecución no puede crear
objetos temporales ni cambiarse al rol propietario.

## Nueve tablas preparadas, actualmente vacías

1. `public.site_content`: conserva `slug`, JSONB de navegación/fotos/eventos/
   novedades/configuración, textos y `updated_at`. No se normaliza durante esta etapa.
2. `public.garage_categories`: categoría por `slug` e índice de referencias.
3. `public.garage_members`: UUID externo, estado y fechas de aprobación.
4. `public.garage_uploads`: UUID, propietario, URL, proveedor y clave únicos.
5. `public.garage_listings`: UUID, propietario, FK de categoría, imágenes JSONB,
   importes, estados y fechas de creación, edición, envío y moderación.
6. `public.garage_submission_events`: historial usado en los límites por socio.
7. `public.event_registrations`: `bigint generated always as identity`, datos de
   contacto y `event_id` textual. El vínculo al evento JSONB sigue siendo lógico;
   no se inventó una FK a una tabla de eventos inexistente.
8. `public.page_counters`: contador `bigint` y función de incremento atómico.
9. `public.media_videos`: UUID, referencias, miniaturas, tamaño, hash, publicación,
   revisión y eliminación lógica. No se guardan bytes ni Base64 en PostgreSQL.

Las fotografías históricas conservan sus URLs Cloudinary. Nuevos archivos siguen
teniendo como destino `C:\MotoClubMedia`; esta preparación no cambia la API multimedia.

Además existen tres tablas internas en `app_private`: `auth_subjects` (referencias
por UUID a Supabase Auth), `user_roles` (autorización ADMIN) y `schema_versions`
(marca `001-local-empty`). Las dos primeras están vacías; la tercera contiene
solo la versión del esquema. No hay usuarios ADMIN o socios reales precargados.

Las FK antes dirigidas a `auth.users` apuntan ahora a `app_private.auth_subjects`,
con el mismo UUID y eliminación restringida. No hay un esquema `auth` local,
usuarios con contraseña propios, sesiones locales ni emisión de JWT. La baja de
una identidad no elimina en cascada sus anuncios.

## Adaptaciones aisladas

`schema.sql` reemplaza `auth.uid()`/`auth.role()` por funciones de contexto local:
identidad verificada por el backend y rol consultado en `app_private.user_roles`.
El rol de ejecución no puede modificar esa asignación. Las nueve tablas tienen
RLS habilitada y forzada, con política explícita para el propietario/migraciones.

Se conservaron propiedad y aprobación de Garage, fotos pertenecientes al dueño,
estados de moderación, 20 cargas/hora, 5 publicaciones/hora y 25 anuncios activos.
Los triggers mantienen los locks transaccionales que serializan los límites.
La finalización de una reserva de foto no permite cambiar dueño, UUID o fecha;
las cargas ya finalizadas conservan sus referencias.

Las lecturas públicas de Garage exigen anuncio y socio aprobados; las de videos
exigen publicación, archivo listo y ausencia de baja lógica. `site_content_public`
filtra contenido oculto antes de entregarlo al navegador. El contador solo puede
incrementarse mediante su función; las inscripciones públicas no exponen sus datos.

`postgres.mjs` incorpora un pool `pg` y transacciones con `SET LOCAL` usando el mismo
cliente. `withUser()` comprueba el token mediante `supabase.auth.getUser()` y luego
establece el UUID/issuer; los roles no se toman de `user_metadata` ni del formulario.
`withPublic()` usa contexto anónimo. El contexto no persiste al devolver la conexión.
La conexión SQL es exclusiva de un backend confiable, nunca del navegador.

Incluye equivalentes aislados de `readSiteContentState` y
`writeSiteContentChanges`, con control de versión y conflictos 409. El parser del
adaptador conserva `bigint`/`numeric` y timestamps con microsegundos como texto,
evitando pérdida de precisión. No se cambiaron las rutas ni los componentes en uso.

Una importación futura podrá preservar fechas y valores mediante una transacción
de `mcj_migration`, `SET LOCAL ROLE mcj_owner` y `SET LOCAL app.import_mode='true'`.
Ese modo solo funciona con la sesión de migración y omite reescrituras operativas
de triggers; las FK, CHECK, UNIQUE y tipos siguen vigentes. No se ejecutó importación.

## Operación del servicio desde el proyecto

Para iniciar o detener el servicio, ejecutar PowerShell como Administrador. Los
scripts detectan el servicio y evitan iniciar una instancia manual duplicada.
La consola SQL continúa usando las credenciales DPAPI de la cuenta instaladora:

```powershell
# Iniciar después de una parada manual; al encender Windows inicia automáticamente:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\local-data\start-postgres.ps1

# Parada ordenada: desconecta clientes y revierte transacciones sin confirmar.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\local-data\stop-postgres.ps1

# Consola local sin mostrar ni escribir una contraseña en argumentos/historial:
powershell.exe -NoProfile -ExecutionPolicy Bypass -File .\local-data\psql-local.ps1 -Role runtime
# Para trabajo de esquema futuro, seleccionar -Role migration y asumir el owner.
```

`ExecutionPolicy Bypass` afecta solo ese proceso. El inicio rechaza un puerto ya
ocupado; los scripts no detienen instancias de otra carpeta. Nunca borrar el
directorio de datos para solucionar una conexión. Los scripts de descarga y
preparación rechazan reemplazar un cluster existente.

El servicio reutiliza `pg_ctl.exe` y `C:\MotoClubData\PostgreSQL`. Se ejecuta con
la identidad virtual `NT SERVICE\MotoClubJujuyPostgreSQL`, administrada por Windows,
sin crear un usuario local con contraseña ni modificar credenciales SQL.
Se verificaron una sola vez el servicio Running/Automatic, su proceso y escucha
exclusiva en `127.0.0.1:5432`, y la respuesta de `motoclubjujuy` mediante un único
SELECT de solo lectura con `mcj_runtime`. Informe: `C:\MotoClubData\postgres-service-result.json`.
Los hashes de `postgresql.conf`, `pg_hba.conf` y `motoclub-local.conf` se conservaron.

## Validación local realizada

Se ejecutó una única validación lógica, sin builds ni suites generales. Se
interrumpió inicialmente por un comparador que esperaba `127.0.0.1` mientras
`inet_server_addr()::text` devolvía `127.0.0.1/32`; se corrigió con `host()` y se
continuaron las comprobaciones pendientes, omitiendo las ya aprobadas.

El informe sin credenciales está en `.postgres-local-validation.json`:

- Conexiones SCRAM correctas para los roles previstos y rechazo de contraseña incorrecta.
- Escucha efectiva exclusivamente IPv4 loopback y ruta de datos correcta.
- Nueve tablas vacías, RLS habilitada/forzada, roles mínimos y FK verificadas.
- UUID, referencias Cloudinary, JSONB, microsegundos y valores superiores a `2^53`
  conservados en las operaciones sintéticas.
- Visitante y socio no pueden acceder a borradores ajenos o gestionar videos;
  un socio no aprobado no puede publicar ni aprobarse.
- ADMIN se autoriza por tabla local, sin confiar en `user_metadata`; ni siquiera
  ADMIN de aplicación puede asignar roles SQL o crear tablas.
- Inscripciones, incremento de contador, FK y control de concurrencia comprobados.
- Fixtures sintéticos retirados, transacciones revertidas y secuencia de
  inscripciones restablecida. Las nueve tablas y referencias de identidad quedaron vacías.

La prueba de contexto usa un cliente Auth simulado, no usuarios reales ni llamadas
a Supabase. La verificación con una sesión real de Supabase Auth queda pendiente.
`validate-local.ps1` rechaza repetir automáticamente una validación existente;
`-Resume` solo continúa una interrumpida con limpieza confirmada y omite checks aprobados.

## Exportación real verificada — 27/11/2026

La conexión existente de Session Pooler se verificó con TLS completo y una
transacción `REPEATABLE READ READ ONLY`. Se agregó únicamente el CA público
descargado desde la URL que usa el Dashboard oficial de Supabase; no se cambió
la credencial cifrada, no se deshabilitó TLS ni se alteró el origen.

Supabase informa PostgreSQL 17.6. Respaldo consistente generado con `pg_dump`
18.7 y el mismo snapshot de la transacción que calculó cantidades y digests:

`C:\MotoClubData\Backups\supabase-2026-11-27T14-44-06-390Z-b3ffdad3`

| Tabla respaldada | Filas SQL |
| --- | ---: |
| `site_content` | 1 |
| `garage_categories` | 5 |
| `garage_members` | 3 |
| `garage_uploads` | 1 |
| `garage_listings` | 1 |
| `garage_submission_events` | 1 |
| `page_counters` | 1 |
| **Total** | **13** |

Eventos, novedades y fotos embebidos se conservan dentro del JSONB de
`site_content`; no están incluidos como filas SQL independientes en ese total.
También se respaldaron tres referencias mínimas de identidad (UUID y estado de
confirmación/baja), sin contraseñas, tokens, sesiones ni metadatos Auth completos.

La carpeta contiene `business.dump`, catálogo de columnas/restricciones/políticas,
funciones de negocio, referencias de identidad y `manifest.json`/`manifest.sha256`.
Se verificaron listado del archivo, decodificación completa sin ejecutar SQL y
SHA-256 de todos los artefactos del manifiesto. Los archivos están fuera del repo
y heredan los permisos privados de `C:\MotoClubData`.

**Importación detenida antes de cualquier escritura:** faltan en Supabase
`event_registrations` y `media_videos`. No se crearon ni se consideraron tablas
vacías de forma implícita. La comparación local se hizo exclusivamente en lectura:
las nueve tablas locales siguen vacías y las columnas de las siete presentes
coinciden en nombre, tipo, nulabilidad e identidad/generación. No se importó ninguna fila.
No se realizó una comparación de datos restaurados porque la importación está bloqueada.

Informe: `comparison-report.json` dentro del respaldo y
`C:\MotoClubData\Private\supabase-export-last.json`. La siguiente decisión debe
confirmar el origen de las dos tablas ausentes o autorizar expresamente que
permanezcan vacías antes de importar el resto. La web continúa leyendo/escribiendo
en Supabase; una importación futura debe considerar cambios posteriores al snapshot.

Herramientas preparadas: `run-supabase-export.ps1` genera un nuevo respaldo
consistente de las tablas existentes; `compare-export-local.ps1` solo compara el
esquema y la vaciedad local. Ninguna de esas herramientas importa datos.

## Próxima etapa, con autorización independiente

### Entrada segura para Session Pooler

`connect-supabase-session.ps1` abre una ventana Windows con URI y clave siempre
ocultas. Se ejecuta con la cuenta instaladora, fuera del sandbox de Codex y sin
necesitar elevación de Administrador:

```powershell
powershell.exe -NoProfile -ExecutionPolicy Bypass -STA -File .\local-data\connect-supabase-session.ps1
```

En Supabase seleccionar **Connect > Session pooler**, puerto **5432**. Pegar la
URI y escribir la clave PostgreSQL por separado. La clave embebida en la URI no
se utiliza; se toma la del campo separado. La ventana acepta opcionalmente el
certificado CA descargado de Supabase. Ambos campos secretos se cifran juntos
con DPAPI en `C:\MotoClubData\Private\supabase-session-pooler.dpapi`; la URI no se
guarda como un nombre de usuario en texto plano. Las ACL quedan para la cuenta
actual, SYSTEM y Administradores; el descifrado DPAPI exige la cuenta/PC originales.

La comprobación hace un solo intento, con TLS y validación del servidor. No usa
opciones de la URI para debilitar TLS. Aplica solo lectura a la sesión y a la
transacción del SELECT de verificación, y termina con ROLLBACK. Esto no cambia
permisos permanentes del rol PostgreSQL. No consulta tablas de negocio ni evalúa
permisos para exportarlas, no exporta y no se conecta al PostgreSQL local.

El resultado sin URI, clave, usuario o nombre del proyecto se guarda en
`C:\MotoClubData\Private\supabase-session-pooler-check.json`. No se muestran
errores crudos del controlador y no hay reintentos automáticos. Si se cancela
la ventana, no se intenta conectar. Reemplazar una credencial existente requiere
confirmarlo dentro de la propia ventana.

1. Obtener un inventario/exportación de solo lectura del origen: esquema real,
   versión PostgreSQL, columnas opcionales, políticas y cantidades. Comparar
   también locale/collation; este cluster usa `C`. No importar un dump completo
   de Supabase ni su esquema Auth directamente sobre este destino.
2. Identificar los UUID de Auth que serán ADMIN y conservar todos los UUID de
   propietarios. Revisar cuentas eliminadas/bloqueadas y planificar cómo actualizar
   `disabled_at`; la comprobación de sesión por sí sola no retira anuncios públicos.
3. Ensayar la carga en una base de preparación separada, preservando JSONB, fechas,
   IDs, secuencias y URLs. No tratar muestras de la prueba multimedia como catálogo real.
4. Completar repositorios de Garage/videos/inscripciones/contador y conectar las
   rutas en un entorno aislado. Conservar los contratos existentes. Probar Supabase
   Auth real, email confirmado al aprobar membresías y asociación de ADMIN por UUID.
5. Preparar API Windows/HTTPS y acceso desde Vercel, todavía sin publicar ni cambiar
   DNS, router o firewall. El puerto 5432 permanecerá privado.
6. Antes del corte: checkpoint manual de datos y archivos, bloqueo de todas las
   escrituras de negocio en origen, importación final, comparación y rollback
   ensayado. No habrá cambio automático al origen ante un fallo del destino.

No se activaron respaldos o tareas ni se migraron datos. PostgreSQL dispone ahora
del servicio de inicio automático solicitado; no se modificaron otros componentes.

Referencias: [binarios oficiales para Windows](https://www.postgresql.org/download/windows/),
[archivo de EDB](https://www.enterprisedb.com/download-postgresql-binaries?lang=en),
[transacciones de node-postgres](https://node-postgres.com/features/transactions),
[validación de usuario Supabase](https://supabase.com/docs/reference/javascript/auth-getuser).

## Preparación del corte final — 30/11/2026

Esta sección actualiza el estado histórico de las etapas anteriores: los 13
registros ya están importados y los servicios Windows/HTTPS/Auth funcionan.
En esta preparación no se aplicaron cambios a ninguna base, variables o despliegue.

### Resultado de la única comparación

Comparación de tres estados: respaldo importado del 27/11, Supabase actual y
PostgreSQL local. Se usó una conexión y una transacción consistente de solo
lectura por base, con TLS verificado en Supabase. Snapshot de origen:
`2026-11-30 13:56:16.452632+00` (10:56:16 de Argentina).

| Tabla | Supabase | Local | Diferencia |
| --- | ---: | ---: | --- |
| `site_content` | 1 | 1 | Ninguna, incluido JSONB |
| `garage_categories` | 5 | 5 | Ninguna |
| `garage_members` | 3 | 3 | Ninguna |
| `garage_uploads` | 1 | 1 | Ninguna |
| `garage_listings` | 1 | 1 | Ninguna |
| `garage_submission_events` | 1 | 1 | Ninguna |
| `page_counters` | 1 | 1 | `home.total_visits`: origen 779, local 774; también difiere `updated_at` |
| `event_registrations` | Ausente | 0 | Se conserva vacía según autorización anterior |
| `media_videos` | Ausente | 0 | Se conserva vacía según autorización anterior |
| **Total** | **13** | **13** | **Una actualización preparada** |

No hubo cambios locales respecto del respaldo, colisiones de UUID, eliminaciones,
referencias Auth nuevas ni diferencias de permisos. Las tres referencias mínimas
de identidad coinciden; RLS local permanece habilitada y forzada. Las alertas por
orden físico de columnas y por calificación `public.` se revisaron sobre archivos,
sin repetir conexiones. Los datos sensibles de Auth no se exportaron.

Artefactos privados, fuera del repositorio:

`C:\MotoClubData\Migration\final-sync-2026-11-30T13-56-25-916Z-3ab634e7`

- `source-snapshot.json` y `local-before.json`: instantáneas completas de negocio
  y referencias mínimas; no incluyen contraseñas, sesiones ni claves.
- `sync-plan.json`: comparación con el respaldo y actualización propuesta.
- `apply-local-PREPARED-ONLY.sql`: actualización local en una transacción, con
  bloqueo de tablas y comprobación previa de cantidades, contenido completo,
  identidades, roles y políticas. Aborta si el destino cambió.
- `rollback-local-PREPARED-ONLY.sql`: reversión de esa actualización en una
  transacción; aborta si hubo cambios posteriores en los registros de negocio.
- `manifest.json` / `manifest.sha256`: tamaños y SHA-256 de los artefactos.
  Los archivos `.initial` conservan la preparación anterior a la revisión offline.
- `comparison-report.json` y `release-candidate.json`: resultado y revisión del
  código candidato, incluidos hashes y despliegue anterior identificado.

Los SQL usan registros tipados de PostgreSQL desde JSONB sin convertir sus valores
numéricos o fechas con JavaScript. Conservan UUID, fechas con microsegundos,
JSONB y URLs. El modo de importación ya existente evita reescrituras de fechas por
triggers y conserva restricciones y relaciones. Ningún SQL se ejecutó.

`prepare-final-sync.ps1` hace una nueva comparación real si se invoca: no volver
a ejecutarlo para consultar este resultado. `review-final-sync-snapshots.mjs`
solo revisó archivos y no permite repetir una revisión completada.

### Código que se publicaría

La copia de trabajo contiene la capa PostgreSQL a través de la API Windows,
Garage con contexto de Supabase Auth/RLS y las rutas y componentes multimedia.
El selector `DATA_BACKEND` permanece como estaba; PostgreSQL continúa en loopback.
Las cargas y videos no se habilitaron ni se cambiaron variables.

**Todavía no hay un commit candidato completo.** Se detectaron 58 archivos de
aplicación modificados o nuevos sin guardar en un commit. Además:

- HEAD local: `87f6f8468953492d951bc87b3eb7d28b696b91b7`.
- Producción verificada: `41703823e109aa4ba746da1b14774c7e92bcc376`.
- Producción está tres commits por delante: correcciones de evento predeterminado,
  guardado de cero eventos y enlaces/icono WhatsApp. Afectan ocho archivos,
  incluidos ADMIN, contenido, secciones públicas y footer.

Antes de publicar hay que reconciliar esas correcciones con la integración local
y crear/revisar un commit completo; no basta con desplegar el HEAD actual.
Solo se descargó el objeto Git de producción para comparar: no hubo merge,
checkout, commit, push ni despliegue. No se ejecutaron builds o auditorías.

### Procedimiento pendiente de corte, requiere autorización

1. Integrar los tres commits de producción en el candidato, conservar los cambios
   locales y guardar la integración completa en Git. Confirmar que Vercel usaría
   ese commit, no el HEAD antiguo. Identificar de nuevo el despliegue anterior si
   producción hubiera cambiado desde esta preparación.
2. Antes de sincronizar, acordar y aplicar una pausa efectiva de todas las
   escrituras de negocio en el origen, incluido incremento de visitas, sesiones
   abiertas de ADMIN/Garage y clientes antiguos. No está implementada por este
   procedimiento; no basta con pausar solamente los formularios de ADMIN.
3. Con el origen quieto, comprobar su vigencia frente a la instantánea y generar
   el delta final si cambió. El contador puede seguir aumentando mientras la web
   anterior funciona: el SQL preparado refleja únicamente el snapshot indicado.
   Ante cambios locales, mantenerlos y resolver cualquier conflicto antes del corte.
4. Verificar manifiesto/hashes y conservar un checkpoint de datos y archivos local
   inmediatamente anterior. Revisar la operación y su inversa. La preparación
   actual no sustituye este checkpoint cuando haya actividad posterior.
5. Solo con autorización expresa, usar `mcj_migration`, `psql -X` y credencial
   cifrada existente para ejecutar el SQL final revisado. Exige en esa sesión
   `mcj.final_sync_approval` igual al `runId` del plan y
   `mcj.source_writes_paused=true`; no incluir contraseñas en comandos o logs.
   `ON_ERROR_STOP`, la transacción y las precondiciones impiden cambios parciales.
   No ejecutar un SQL vencido ni saltarse sus controles.
6. Publicar únicamente el candidato autorizado. No habilitar cargas durante este
   corte. Una comprobación funcional posterior debe cubrir lectura, autorización
   Garage/ADMIN y API Windows; sin alterar contenidos reales para probar.

### Rollback

- Despliegue anterior identificado, todavía sin ejecutar rollback:
  `dpl_F6aooTnJKzS9dM7EYM3Q5N5Bkege`, commit `41703823e109aa4ba746da1b14774c7e92bcc376`.
  Volver a este despliegue inmutable conserva su comportamiento anterior sobre
  Supabase; cambiar una variable por sí solo no cambia un despliegue ya construido.
- Si el corte falla antes de nuevas escrituras locales: mantener la pausa, volver
  al despliegue anterior autorizado y aplicar la inversa local solo si sus guardas
  confirman el estado esperado. Reabrir el origen después de comprobar el destino
  efectivo de lectura/escritura. No modificar Supabase Auth ni Cloudinary.
- Si hubo nuevas escrituras en PostgreSQL: pausar las escrituras, conservar un
  checkpoint y reconciliar los cambios antes de volver al origen. No ejecutar la
  inversa a ciegas ni cambiar el selector para ocultar datos locales nuevos.
- Conservar PostgreSQL y `C:\MotoClubMedia` para recuperar datos y referencias.
  No eliminar archivos multimedia ni imágenes de Cloudinary durante el rollback.

Estado: sincronización preparada y no aplicada; publicación pendiente de candidato
Git reconciliado, actualización final con origen quieto y autorización de despliegue.

## Ejecución autorizada del corte — 30/11/2026

El usuario autorizó integrar main, publicar el commit, realizar una sincronización
final, desplegar en el proyecto original y habilitar las cargas tras validar la
conexión. El checkpoint Git previo se conserva en el stash y los tres commits de
producción ya se integraron. No se reemplazan claves.

`prepare-final-sync.ps1 -ApplyAuthorizedCutover` agrega una pausa controlada antes
del snapshot final. Usa triggers de sentencia exclusivamente en las tablas de
negocio presentes en Supabase: rechazan INSERT/UPDATE/DELETE/TRUNCATE de clientes
antiguos, sin tocar Auth, sesiones, filas o URLs. La pausa se instala en una
transacción después de esperar las escrituras en curso, con tiempos de espera
acotados. Si la preparación/importación falla antes del COMMIT, retira su propia
pausa y revierte la transacción local. Si se pierde la confirmación del COMMIT,
conserva la pausa y se detiene para evitar dos destinos de escritura activos.

La aplicación del delta usa las guardas, snapshot y respaldo descritos arriba;
la integridad se comprueba dentro de la misma transacción antes de confirmar.
La pausa del origen se conserva tras el éxito: las escrituras se reanudan en
Windows al promover la aplicación. Esto impide que pestañas antiguas escriban en
Supabase después del cambio. Para revertir, `resumeBusinessWrites` exige el mismo
runId y valida sus objetos antes de retirarlos; nunca elimina objetos ajenos.

`release-vercel.mjs` opera solo sobre el proyecto original verificado. Valida
la conexión firmada y conserva el despliegue anterior antes de cambiar flags.
El despliegue se construye desde un checkout del commit, sin archivos `.env`
locales, y se prepara con `--prod --skip-domain`; el dominio se asigna después
de una sincronización confirmada. No deben subirse las credenciales a Git.

La comprobación funcional usa las credenciales ADMIN existentes ingresadas por
ventana local y cifradas con DPAPI. Crea una foto técnica sin agregarla a galerías
y un video pequeño de prueba, verifica recuperación y Range, y elimina el video
del catálogo al terminar. El original se conserva y no se borran archivos
compartidos. Los informes están en `C:\MotoClubData\Private\production-cutover-*.json`;
no contienen secretos. La credencial temporal debe retirarse tras la comprobación.
El informe final de ejecución, y no esta descripción del procedimiento, determina
si la publicación terminó correctamente.
