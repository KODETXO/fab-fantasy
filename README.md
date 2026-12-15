# FAB-Fantasy — Cadete Masculina Federada (Álava)

Sitio fantasy para la liga **CADETE MASCULINA FEDERADA** de la Federación Alavesa de
Baloncesto, con datos reales de [basketaraba.com](https://www.basketaraba.com/actadigital/jornada).

Incluye resultados, clasificación, mercado de jugadores, quintetos fantasy con
presupuesto y capitán, marcador en directo, y clasificaciones entre los equipos reales,
además de ligas privadas con código de invitación para jugar con tus amigos. Con cuenta, tus quintetos
se guardan en el servidor; sin cuenta puedes jugar igualmente (se guardan en el navegador).
Al crear la cuenta, el quinteto de invitado se guarda automáticamente como primer equipo
(con el grupo de sus jugadores, o «Ambos grupos» si mezcla los dos).

## Uso

```bash
npm install
npm run dev
# abre http://localhost:8000
```

El servidor de desarrollo sirve el sitio y las funciones de `/api`. Sin `DATABASE_URL`
usa **PGlite** (Postgres embebido) en `.data/pglite`, así que no hace falta instalar nada
más para probar las cuentas en local.

## Cuentas y equipos

Al crear la cuenta se elige un **apodo** y el grupo del **primer equipo** (Grupo A o
Grupo B). El apodo es lo único que se ve en las clasificaciones: el email nunca se
muestra. Se puede cambiar en cualquier momento pulsándolo en la cabecera.

Sin equipo no se puede fichar: hasta crear el primero, el mercado muestra un aviso y los
botones de fichar quedan desactivados. Sin cuenta se puede seguir probando el mercado,
pero el sitio avisa de que ese equipo **no se guardará en ninguna cuenta** (solo en el
navegador) y no competirá en la liga.

El mercado se cierra **por equipo**, no de golpe: al empezar el partido de un club solo
se bloquean sus jugadores; los demás siguen disponibles hasta que empiece su propio
partido. Se puede quitar a cualquiera del quinteto en todo momento.

Desde «Mi quinteto» se pueden crear más equipos, también en el otro grupo, y cambiar
entre ellos con las pestañas de equipo. El botón **Borrar equipo** elimina el equipo
abierto (no se puede deshacer).

Al crear un equipo se puede elegir uno de los dos grupos o **«Ambos grupos»**: un
quinteto mixto que ficha jugadores de los dos grupos respetando el presupuesto y el
máximo de 2 por club.

Un equipo de grupo ficha solo jugadores de los clubes de **su grupo** (el mixto puede
con cualquiera de los dos): el mercado, el presupuesto y las reglas (5 jugadores, máximo
2 por club, 50 créditos) se validan otra vez en el servidor, no solo en el navegador.

Sesiones con cookie `HttpOnly` (30 días) y contraseñas con `scrypt`. Endpoints:

```
POST   /api/auth/signup   { email, password, groupId, players?, captain? }
POST   /api/auth/login    { email, password }
POST   /api/auth/logout
GET    /api/me            → { user, teams }
GET    /api/teams
POST   /api/teams         { groupId, teamName? }
PUT    /api/teams/:id     { players, captain, name? }
DELETE /api/teams/:id
PATCH  /api/me            { nickname }
GET    /api/live          → { updatedAt, matches } (marcador en directo)
GET    /api/liga          → { standings, nextRound } (público, solo apodos)
GET    /api/leagues
POST   /api/leagues       { name }
POST   /api/leagues/join  { code, teamId? }
GET    /api/leagues/:id
PATCH  /api/leagues/:id   { teamId }   (elige el equipo que compite)
POST   /api/leagues/:id   (salir)      DELETE /api/leagues/:id (solo el creador)
```

## Ligas privadas

Desde la pestaña «Ligas» cualquier cuenta puede crear una liga privada. Recibe un
código de 6 caracteres que se comparte con los amigos: ellos entran en «Ligas» →
«Unirme con código». La clasificación de la liga suma los equipos de todos sus
miembros, ordenados por puntos fantasy de la temporada.

Cada liga privada tiene un **grupo** (A, B o ambos) que se elige al crearla. Al crear la
liga o unirse con un código se elige también el **equipo** con el que se compite (solo
se ofrecen los equipos de ese grupo) y, dentro de la liga, el selector «Tu equipo aquí»
permite cambiarlo o quedarse sin equipo. Un usuario con varios equipos puede entrar en
ligas distintas con equipos distintos.

## Actualizar los datos

```bash
python3 scripts/scrape.py
```

El scraper lee los grupos de la categoría, el calendario y la clasificación, descarga
las actas de los partidos jugados, calcula los puntos fantasy y escribe
`data/league.json` (y los escudos en `assets/logos/`). Del apartado «jornada» toma
además la fecha, la hora y la pista reales de los próximos partidos (incluidos los
aplazamientos), que son los que fijan el cierre del mercado. La pestaña **LIVE**
consulta el marcador de la federación cada 30 segundos a través de `/api/live`. Guarda
una caché en `.cache/` para no repetir peticiones.

La pestaña **Jornada** también usa `/api/live`: en cuanto un partido aparece como
final en el marcador de la federación pasa a «Últimos resultados» (con la etiqueta
«Final») sin esperar a que el workflow publique la instantánea, y deja de estar en
«Próxima jornada». La próxima jornada de cada grupo es la más cercana que todavía
tenga partidos por jugar: cuando una jornada termina, la siguiente aparece sola, y
los partidos atrasados se quedan en «Aplazados pendientes».

`/api/live` también trae la fecha, la hora y el campo de los próximos partidos: en
cuanto la federación los publica se vuelcan en «Jornada» (y en la portada), sin
esperar a la siguiente actualización de datos. El workflow también publica los
cambios de fecha, hora o campo aunque todavía no haya terminado ningún partido.

Al pulsar cualquier partido se abre su ficha: marcador y pista, comparativa «cara a
cara» de los dos equipos en barras (puntos, triples, tiros libres, faltas y fantasy) y la
tabla de cada jugador en ese partido. En los partidos que aún no se han jugado la
comparativa es de la temporada, y en los que acaban de terminar en LIVE se muestra
el marcador del directo mientras llega el acta.

En producción esto se hace solo: el workflow `.github/workflows/update-data.yml`
comprueba los datos **cada 15 minutos de viernes a domingo** entre las 06:00 y las
22:00 UTC (GitHub no admite zonas horarias en el cron), y una vez al día el resto
del tiempo. Publica **en cuanto termina cualquier partido**: en ese momento el
resultado pasa a «Últimos resultados» y desaparece de «Próxima jornada». Hace
commit y push a `master`, lo que dispara el despliegue de Vercel.
También se puede lanzar a mano desde *Actions → Actualizar datos de la liga → Run workflow*.

## Puntuación fantasy

| Acción | Puntos |
| --- | --- |
| Punto anotado | +1 |
| Triple anotado | +1 |
| Tiro libre anotado | +0,5 |
| Falta personal | −1 |
| Capitán | ×2 |

Reglas de plantilla: 5 jugadores, máximo 2 por club, 50 créditos. El precio de cada
jugador se deriva de su media fantasy.

## Despliegue en Vercel

El proyecto ya está listo para Vercel: sitio estático + función Node `api/[...path].js`.
`vercel.json` incluye la instantánea de la liga en la función y define las cabeceras de
caché; `.vercelignore` deja fuera el scraper y la caché.

1. Crea una base Postgres (por ejemplo [Neon](https://neon.tech), plan gratuito) y copia
   su cadena de conexión.
2. En Vercel → *Settings → Environment Variables* añade `DATABASE_URL` con esa cadena
   (el esquema se crea solo en la primera petición).
3. Publica:

```bash
npx vercel login
npx vercel link --yes --project fab-fantasy
npx vercel deploy --prod
```

Producción: **https://fab-fantasy.vercel.app** (proyecto `fab-fantasy`, el dominio
`cmf-fantasy.vercel.app` sigue como alias antiguo).

Sin `DATABASE_URL` el sitio sigue funcionando en modo invitado, pero el registro y el
acceso responderán `503`.

## Estructura

```
index.html              app de una sola página
assets/css/styles.css
assets/js/app.js
assets/logos/           escudos descargados
data/league.json        instantánea de la liga
api/[...path].js        API de cuentas y equipos
api/_lib/               base de datos, sesiones, validación
scripts/dev-server.mjs  servidor local (estático + API)
scripts/scrape.py       generador de la instantánea
```
