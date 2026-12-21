# Política de privacidad de TabRunner

_Última actualización: 2026-12-17 · Se aplica a TabRunner para navegadores Chromium (Chrome, Brave,
Edge, Arc, Opera, Vivaldi)._

Este documento también existe en [inglés](PRIVACY.md). Si la traducción y el texto en inglés
difieren, prevalece el texto en inglés.

**En resumen:** TabRunner es un agente de navegador que ejecutas tú. No hay servidor de TabRunner,
ni cuenta, ni telemetría, ni servicios de analítica. Todo lo que escribes o configuras se queda en
tu dispositivo, en el almacenamiento local de tu navegador. Los únicos destinos de tus datos son (1)
el proveedor de IA que **tú** hayas configurado, (2) los sitios web en los que le pidas a TabRunner
que actúe y, solo si los usas, (3) un puente MCP local en tu propio equipo, (4) la dirección
desde la que importes una habilidad, (5) el servicio de Jev que elijas, (6) los servidores MCP
remotos que añadas, (7) las direcciones de tus webhooks y (8) GitHub, cuando reportes un
problema.

---

## 1. Qué recopila TabRunner

**No recopilamos nada.** TabRunner no tiene backend, ni sistema de cuentas, ni telemetría. En ningún
momento se comunica con los desarrolladores, con un servidor de licencias ni con ningún servicio de
analítica, tampoco mientras se ejecuta. La extensión funciona íntegramente entre tu navegador, el
proveedor que hayas configurado y los sitios en los que la pongas a trabajar.

**Lo que tú aportas.** TabRunner guarda en el almacenamiento local de tu navegador
(`chrome.storage.local`, en el namespace `local:tabrunner:*`):

- **Configuración de proveedores**: los proveedores que configuras (nombre, URL base, formato de la
  API y, de forma opcional, el modelo preferido) y la **clave de API** que pegas o el **token de
  inicio de sesión** de una suscripción. Las claves y los tokens se guardan localmente para que solo
  tengas que escribirlos una vez.
- **Historial de chats**: el texto de tu tarea, las respuestas del proveedor, los planes y las
  acciones de TabRunner. El plan puede incluir el sitio, los nombres de los botones y los pasos
  que dejaste para confirmar más tarde o rechazaste. TabRunner guarda los 50 chats más recientes.
- **Documentos de memoria**: los archivos opcionales `AGENTS.md` (tus instrucciones permanentes) y
  `MEMORY.md` (lo que TabRunner ha aprendido), que aparecen en el panel Configuración → Memoria.
- **Habilidades**: las recetas opcionales que aparecen en Configuración → Habilidades (nombre,
  descripción, sitios, instrucciones), ya estén escritas a mano, extraídas de un chat o importadas.
- **Conexiones**: la clave de Jev y, de cada servidor MCP remoto y cada webhook que añadas, la
  dirección y los encabezados de autenticación que guardes.
- **Preferencias**: el tema, el idioma, si quieres revisar todos los planes en el panel lateral y si la opción de omitir permisos está activada.

## 2. Qué procesa TabRunner y adónde van los datos

Cuando se ejecuta una tarea, TabRunner lee la página en la que estás trabajando y la convierte en
una **instantánea compacta del árbol de accesibilidad** (`[ref=e12] button "Submit"`), que no
incluye el HTML en bruto ni los scripts o archivos multimedia de la página. Esa instantánea, el
texto de tu tarea, el chat hasta ese momento y la captura de pantalla de la página, si se toma, se
envían **al proveedor que hayas configurado**, con tu propia clave de API o tu inicio de sesión con
suscripción, a través de HTTPS. Las respuestas del proveedor y sus llamadas a herramientas vuelven a
la extensión, que las ejecuta en tu navegador como entrada real de usuario. Cuando el árbol y las
pulsaciones de teclas no bastan, una llamada a herramienta también puede **ejecutar un script breve
dentro de la página** (para fijar el valor de un campo rebelde o leer algo que el árbol omite) y
leer la **actividad de red y de consola** de la pestaña (direcciones y códigos de estado, nunca el
contenido de las respuestas). Los resultados de los scripts tienen un tamaño limitado y, antes de
sumarse al chat, se les quita todo lo que parezca una credencial. Como cualquier otra acción, los
scripts solo se ejecutan dentro de una tarea que hayas iniciado.

**Antes de que revises el plan**, TabRunner envía tu tarea y la primera instantánea de la página
a tu proveedor para que prepare el plan. El proveedor también ve los cambios que pides, qué pasos
quieres confirmar en el momento y si has rechazado alguna acción.

**TabRunner nunca envía tus datos a ningún otro lugar.** Esta es la lista completa de destinatarios
en la red:

1. **El proveedor que hayas configurado**: el proveedor de modelos (o el endpoint personalizado) que
   hayas elegido. Recibe la tarea, las instantáneas de las páginas, las capturas de pantalla y tu
   clave de API o el token de tu inicio de sesión para la autenticación. La clave o el token se
   transmite solo a ese proveedor, mediante TLS, como parte de la propia API del proveedor.
2. **Los sitios web que le pidas controlar**: navegar, hacer clic y escribir en un sitio produce el
   mismo tráfico que tu propio navegador, con las sesiones que ya tienes iniciadas. TabRunner no
   redirige, no registra ni captura ese tráfico más allá de lo que ya ve el propio sitio.
3. **Un puente MCP local en tu propio equipo, si ejecutas uno**: un cliente de IA que ejecutes tú
   (Claude Code, Claude Desktop) puede controlar TabRunner a través de un daemon que escucha en
   `127.0.0.1`. Nada fuera de tu equipo puede acceder a él, y el daemon no guarda nada: retransmite
   las tareas que entran y el progreso de las ejecuciones que sale. Solo existe mientras lo
   ejecutas; si no, TabRunner no se conecta a nada. Consulta [docs/mcp.md](docs/mcp.md).
4. **La dirección de una habilidad, solo cuando importas una**: Configuración → Habilidades →
   Importar accede a la dirección https que escribas, en el momento en que lo pidas; no se adjunta
   nada tuyo aparte de la propia solicitud. Si indicas un repositorio de GitHub en lugar de un
   archivo, TabRunner primero le pide a la API pública de GitHub la lista de archivos de ese
   repositorio y luego descarga todas las habilidades que encuentre en ella (hasta 25), para que
   elijas cuáles guardar. TabRunner nunca descarga ni actualiza habilidades por su cuenta.
5. **Jev, solo si añades una clave de Jev**: Configuración → Proveedores → Jev. Jev es un modelo
   económico al que tu modelo puede pasarle tramos rutinarios de clics y escritura. En cada paso de
   ese tramo, el servicio que elegiste (TypeSafe, OpenRouter, Cloudflare Workers AI o Vercel AI
   Gateway) recibe tu clave de Jev, la dirección y el título de la página, una lista de sus
   controles (qué tipo es cada uno, su etiqueta, su valor actual y el texto que lo rodea), hasta
   3000 caracteres del texto en pantalla, el objetivo que escribió tu modelo, los valores que Jev
   puede escribir y sus últimos pasos. Los campos de contraseña y de tarjeta nunca están en esa
   lista. TypeSafe, que desarrolla Jev, no entrena modelos con estos datos y solo los guarda el
   tiempo necesario; OpenRouter y Vercel se los pasan a TypeSafe; Cloudflare ejecuta Jev por su
   cuenta y no guarda nada. Sin clave, o con Jev desactivado, no se envía nada a ninguno de ellos.
6. **Servidores MCP remotos, solo si añades uno**: Configuración → MCP → Conectar a servidores
   MCP. Cuando empieza una tarea, y cuando pulsas Probar conexión, TabRunner se conecta a cada
   servidor activado para ver qué herramientas ofrece y le envía los encabezados de autenticación
   que guardaste. En las tareas del panel lateral y en las programadas, TabRunner te pide permiso
   cada vez que va a usar una herramienta remota, aunque ya hayas aprobado el plan. En cada llamada,
   el servidor recibe los datos que preparó el modelo. Pueden incluir texto de la página o del chat.
   Si un servidor te pregunta algo durante una tarea, tu respuesta va a ese servidor. Lo que el
   servidor haga con esos datos depende de quien lo gestione. Sin servidores, o con todos
   desactivados, TabRunner no se conecta a ninguno.
7. **Tus webhooks, solo si añades uno**: Configuración → Comportamiento → Webhooks. Cuando ocurre
   el evento que elegiste (una tarea empieza, termina, espera tu respuesta o da un error), TabRunner
   envía un POST a la dirección que indicaste, con los encabezados que guardaste. Incluye el
   evento, la hora, el id del chat y el texto de la tarea y, según el evento, el resumen y cómo
   terminó la tarea, la pregunta y sus opciones, o el mensaje de error. Cada texto se corta a los
   2000 caracteres. Se envía una sola vez, sin reintentos. Sin webhooks, no se envía nada.
8. **GitHub, solo cuando reportas un problema**: "Reportar un problema", o "Reportar en GitHub"
   debajo de un error, te muestra antes el texto: un título y los detalles, con la versión y el
   idioma de TabRunner, el user-agent de tu navegador, el nombre, el formato de la API y el modelo
   del proveedor, el host de su dirección y el error, si lo hay. Aparte del error, TabRunner no
   añade nada del chat ni de la página, y nunca tu clave de API. En el error, cambia por `[hidden]`
   lo que parece una clave, un correo o la ruta de un archivo tuyo, pero se le puede escapar algo,
   así que lee el texto antes. Puedes editarlo o dejar fuera los detalles. Cuando haces clic en
   "Abrir GitHub", el texto va a GitHub dentro de la dirección de su página de nuevo issue: GitHub
   lo recibe y el historial de tu navegador guarda esa dirección, aunque nunca envíes el issue. El
   texto solo se convierte en un issue público si lo envías allí.

Nadie más (ni servidores intermedios, ni proxies, ni servicios de analítica, ni servidores de los
desarrolladores) recibe nunca tus datos.

**El sitio tabrunner.app es independiente de la extensión.** En las páginas en portugués, el enlace
de ayuda ("Ajuda") usa featury, el servicio que muestra nuestro centro de ayuda. Esas páginas cargan
el script de featury al abrirse, y featury recibe lo que buscas o comentas en la ayuda. La extensión
no usa featury.

## 3. Lo que sigue siendo privado

- **Los campos sensibles nunca salen de la página.** Los campos de contraseña, de número de tarjeta
  y otros campos `password` o sensibles se excluyen del árbol de accesibilidad, así que no se envían
  al modelo. Además, antes de que cualquier resultado de script se sume al chat, se eliminan los
  valores que parezcan credenciales (tokens, claves de API, cookies).
- **Las capturas de pantalla para el modelo son temporales.** Una captura tomada para el contexto
  del modelo se comprime (JPEG q80) y se elimina antes de guardar la transcripción en el
  almacenamiento. Las imágenes que adjuntas tú, cuando el modelo admite imágenes, se guardan como
  parte de esa transcripción.
- **Las grabaciones de guías paso a paso se quedan en el dispositivo.** Si pides que se documente
  una tarea, las capturas de cada paso se guardan en la base de datos local de este navegador. Nunca
  se incluyen en lo que se envía al modelo, así que una grabación no puede llegar a tu proveedor. Se
  eliminan junto con el chat al que pertenecen, y toda la función se puede desactivar en
  Configuración → Guías paso a paso.
- **Almacenamiento solo local.** Toda la configuración y todo el historial están en el
  almacenamiento local de tu navegador, en este dispositivo. Al desinstalar la extensión, se borran.

## 4. Lo que puedes controlar

- **Eliminar un chat**: Historial → ⋯ → Eliminar. Borra esa transcripción de este dispositivo.
- **Borrar la memoria**: Configuración → Memoria. Elimina cualquier dato recordado desde su fila, o
  desactiva "Recordar lo que aprende" para que no se guarden datos nuevos. Así ese contenido deja de
  enviarse con las próximas tareas.
- **Quitar un proveedor**: Configuración → Proveedores → Eliminar. Borra la clave de API o el token
  de inicio de sesión guardados; puedes volver a configurarlo cuando quieras.
- **Quitar la clave de Jev**: Configuración → Proveedores → Jev → Quitar clave. El interruptor de
  esa sección, o el del menú de ajustes del panel, desactiva Jev y conserva la clave.
- **Eliminar una habilidad**: Configuración → Habilidades. El interruptor pausa una habilidad sin
  eliminarla; si la eliminas, deja de usarse en todas las próximas tareas.
- **Eliminar un servidor MCP o un webhook**: Configuración → MCP, o Configuración → Comportamiento
  → Webhooks. El interruptor lo desactiva sin eliminarlo; Eliminar lo borra junto con sus
  encabezados guardados.
- **Detener en cualquier momento**: Esc o el botón Detener del panel, el botón de detener de la
  lista de la franja Tareas, o cerrar la pestaña controlada por la tarea: cualquiera de estas
  opciones detiene esa tarea. Cerrar el panel NO detiene una tarea: la tarea usa tu pestaña actual
  (o abre una propia cuando no hay ninguna página con la que trabajar) y sigue trabajando después de
  cerrar el panel. Esa es precisamente la idea: lanzarla y olvidarte. Cuando una tarea se detiene,
  ya no se envía nada.
- **Desinstalar**: quitar la extensión desde `chrome://extensions` elimina todo su almacenamiento
  local.

## 5. Para qué sirve cada permiso

| Permiso                               | Para qué sirve                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `debugger`                            | Entrada real y de confianza: los clics y las pulsaciones de teclas se envían a través del Chrome DevTools Protocol para que los sitios no puedan ignorarlos. También es el canal de la herramienta de scripts en la página y del registro de red y consola, siempre dentro de una tarea que hayas iniciado.                                                                                                                                                                                                                                   |
| `scripting`                           | Inyecta en la pestaña que lee TabRunner el script que genera la instantánea del árbol de accesibilidad, y también el que fija el valor de un campo cuando las pulsaciones de teclas no surten efecto.                                                                                                                                                                                                                                                                                                                                         |
| `sidePanel`                           | Aloja la interfaz del chat donde escribes las tareas y sigues la ejecución.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| `tabs`                                | Usa tu pestaña actual o abre una pestaña propia para la tarea, lee la URL y el título, y cambia de pestaña cuando una tarea hace referencia a otra pestaña abierta.                                                                                                                                                                                                                                                                                                                                                                           |
| `activeTab`                           | Da acceso a la pestaña desde la que envías una tarea, acción por acción.                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| `storage`                             | Guarda localmente la configuración de los proveedores, el historial y la memoria.                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| `unlimitedStorage`                    | Evita que el navegador descarte las grabaciones de guías paso a paso. Una tarea documentada guarda una captura de cada paso en la base de datos local de este navegador, y una sola grabación puede ocupar decenas de megabytes. Las imágenes se quedan en el dispositivo y nunca se envían al modelo.                                                                                                                                                                                                                                        |
| `notifications`                       | Te avisa cuando una tarea en segundo plano termina, falla o se detiene para preguntarte algo mientras el panel está cerrado.                                                                                                                                                                                                                                                                                                                                                                                                                  |
| `alarms`                              | Inicia las tareas que programaste, vuelve a conectar el puente MCP local y mantiene las tareas largas en marcha con el panel cerrado.                                                                                                                                                                                                                                                                                                                                                     |
| `declarativeNetRequestWithHostAccess` | Quita el encabezado `Origin` de las llamadas que el propio TabRunner hace al proveedor que hayas configurado. Un inicio de sesión con suscripción (en lugar de una clave de API pegada) se rechaza cuando la solicitud llega con un origen de navegador. La regla solo se aplica a una lista fija de hosts de API de proveedores y solo modifica los encabezados de las solicitudes a esos hosts, nunca los de las páginas que visitas ni los del sitio que se está automatizando. No bloquea nada, no redirige nada y no lee ninguna página. |
| Permisos de host (`<all_urls>`)       | TabRunner necesita poder navegar por cualquier sitio que le pidas usar, leerlo e interactuar con él. Solo usa este permiso mientras hay una tarea en ejecución.                                                                                                                                                                                                                                                                                                                                                                               |

## 6. Protecciones

- **Panel lateral.** Por defecto, los planes empiezan al momento. Si TabRunner prevé una acción
  como enviar un mensaje, pagar una factura o borrar un archivo, espera a que revises el plan
  completo antes de empezar. Para revisar todos los planes, ve a Configuración → Comportamiento
  y desactiva la opción de empezar sin revisión.
- **Tu aprobación.** Los pasos sensibles llevan una casilla. Marca un paso para que TabRunner
  lo haga sin volver a preguntarte en esa tarea; si lo dejas desmarcado, te pide permiso una
  vez antes de que empiece el paso. Los demás pasos se ejecutan directamente, salvo que la
  acción en sí parezca un compromiso. Comprueba el sitio y el nombre del botón antes de
  permitir un paso. TabRunner vuelve a preguntar si el plan cambia una consecuencia o un
  destino, o si detecta un pago imprevisto. Las herramientas de MCP remotas y la creación de
  una programación siguen pidiendo permiso aparte. La IA puede equivocarse sobre lo que hace
  un botón, así que TabRunner puede no detectar el efecto de una acción.
- **Omitir permisos.** En Configuración → Comportamiento puedes saltarte la revisión del plan
  y las confirmaciones de acción en las tareas del panel. TabRunner sigue preguntando antes de
  herramientas de MCP remotas, antes de crear una programación y antes de cambiar una página
  con texto que aún no has enviado. Las tareas programadas siguen deteniéndose antes de las
  acciones con consecuencias.
- **Tareas programadas.** El panel te pide permiso por separado antes de programar una tarea.
  Las tareas programadas se ejecutan sin que tengas que volver a revisar el plan. Antes de pagar,
  enviar, borrar o confirmar algo en tu nombre, o de usar una herramienta MCP remota, la tarea se
  detiene y espera tu visto bueno.
- **Clientes MCP.** Las tareas que delegas a través de un cliente empiezan sin que revises el plan
  en el panel. El cliente debe mostrarte las preguntas de TabRunner y transmitir tus respuestas.
  Si controla el navegador directamente, no pasa por el modelo ni por las confirmaciones de
  TabRunner. En ese caso, el propio cliente debe pedirte permiso. TabRunner identifica la pestaña
  controlada y registra las acciones en el historial del chat con el nombre del cliente.
- **Nada de vigilancia en segundo plano.** TabRunner solo lee páginas y actúa en ellas mientras se
  ejecuta una tarea que hayas iniciado tú, y solo en las pestañas que usa esa tarea.

## 7. Cambios en esta política

Si la forma en que TabRunner trata los datos cambia de un modo que afecte a esta política, se
actualizará este documento y el cambio de versión se indicará en el registro de cambios de esa
versión. Los cambios sustanciales se destacarán en las notas de la versión de la extensión.

## 8. Empresa y contacto

**OPENWINGS AUTOMACAO COMERCIAL LTDA.** (Openwings) es la empresa brasileña que publica
TabRunner. Su CNPJ es **63.852.648/0001-06** (identificación fiscal de empresas en Brasil).

Domicilio social: Rua Padre João Wislinski, 441, Santa Cândida, Curitiba, PR, 82630-494, Brasil.

Si tienes preguntas sobre esta política, escribe a
[contato@openwings.com.br](mailto:contato@openwings.com.br).
