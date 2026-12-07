# UPG Awards – Backend de votaciones

API REST (Node.js + Express + SQLite) que guarda los votos de UPG Awards. Todo el contenido
(ediciones, categorías, nominados, ganadores) vive en la base de datos y se cambia por API,
**sin tocar código ni el frontend**.

## Puesta en marcha local

Requiere Node.js 22.13 o superior (no hace falta compilar nada: usa el SQLite integrado de Node).

**Windows (PowerShell):**
```powershell
npm install
$env:ADMIN_KEY = "una-clave-larga-y-aleatoria"   # mínimo 16 caracteres
npm run seed      # carga las 14 categorías del HTML (con nominados de ejemplo) y las ediciones 1 y 2
npm start         # http://localhost:3000/api
npm test          # tests automáticos
```
La variable `$env:ADMIN_KEY` solo vale para esa ventana de PowerShell; vuelve a definirla si la cierras.

**macOS / Linux:** igual, pero con `export ADMIN_KEY="una-clave-larga-y-aleatoria"`.

El seed es repetible: no duplica nada si las ediciones ya existen.

## Conceptos

| Concepto | Qué es |
|---|---|
| **Edición** | `tercera-edicion`, etc. Estado: `draft` (oculta), `open` (se puede votar), `closed` (solo lectura). Solo una es `isCurrent`. |
| **Categoría** | Premio con título, descripción, icono y orden. |
| **Nominado** | Pertenece a una categoría; nombre y foto opcional. |
| **Código de voto** | Un código por persona (p. ej. `K7QF-M3XA`) para evitar votos duplicados. |
| **Papeleta** | Los votos de una persona. Puede votar solo en algunas categorías y **volver a enviar para cambiarlos** mientras la edición esté `open`. |

### Qué pasa cuando los datos cambian
- Añadir/renombrar/reordenar categorías y nominados en cualquier momento: el frontend lo recoge solo, porque lo lee de la API.
- Un nominado o categoría **con votos no se puede borrar** (409). Se desactiva con `{"active": false}`: desaparece de la votación pero sus votos se conservan.
- Cambios de esquema futuros: añade una migración al final del array `MIGRATIONS` de `src/db.js`.

## Administración (cabecera `X-Admin-Key`)

```bash
H='-H Content-Type:application/json -H X-Admin-Key:$ADMIN_KEY'
API=http://localhost:3000/api

# Ver la edición completa (incluye inactivos)
curl $API/admin/editions/tercera-edicion -H "X-Admin-Key: $ADMIN_KEY"

# Sustituir un nominado de ejemplo por uno real
curl -X PATCH $API/admin/nominees/1 -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"name":"Marti","photoUrl":"https://tu-dominio.com/fotos/marti.jpg"}'

# Añadir un nominado a la categoría 3 / crear una categoría nueva
curl -X POST $API/admin/categories/3/nominees -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' -d '{"name":"Gerytuber"}'
curl -X POST $API/admin/editions/tercera-edicion/categories -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"title":"Fichaje del año","description":"...","icon":"⚽"}'

# Generar códigos de voto (uno por persona)
curl -X POST $API/admin/editions/tercera-edicion/codes -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"labels":["Marti","Mate","Dufac"]}'      # o {"count":20}

# Quién ha votado ya
curl $API/admin/editions/tercera-edicion/codes -H "X-Admin-Key: $ADMIN_KEY"

# Resultados en privado / exportar CSV
curl $API/admin/editions/tercera-edicion/results -H "X-Admin-Key: $ADMIN_KEY"
curl $API/admin/editions/tercera-edicion/export.csv -H "X-Admin-Key: $ADMIN_KEY" -o votos.csv

# Cerrar la votación y publicar resultados (los ganadores aparecen solos; empate = sin ganador hasta fijarlo a mano)
curl -X PATCH $API/admin/editions/tercera-edicion -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"status":"closed","resultsPublic":true}'
# Fijar un ganador manualmente (también para ediciones antiguas)
curl -X PATCH $API/admin/categories/3 -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' -d '{"winner":"Gerytuber"}'

# Borrar todos los votos de una edición (p. ej. tras pruebas)
curl -X DELETE $API/admin/editions/tercera-edicion/ballots -H "X-Admin-Key: $ADMIN_KEY"

# Nueva edición el año que viene
curl -X POST $API/admin/editions -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"slug":"cuarta-edicion","name":"Cuarta edición"}'
curl -X PATCH $API/admin/editions/cuarta-edicion -H "X-Admin-Key: $ADMIN_KEY" -H 'Content-Type: application/json' \
  -d '{"status":"open","isCurrent":true}'
```

Endpoints admin completos: `GET/POST /admin/editions`, `GET/PATCH /admin/editions/:slug`,
`POST /admin/editions/:slug/categories`, `PATCH/DELETE /admin/categories/:id`,
`POST /admin/categories/:id/nominees`, `PATCH/DELETE /admin/nominees/:id`,
`GET/POST /admin/editions/:slug/codes`, `GET /admin/editions/:slug/results`,
`GET /admin/editions/:slug/export.csv`, `DELETE /admin/editions/:slug/ballots`.

## Despliegue

Necesita un servidor Node con **disco persistente** (SQLite es un archivo). Opciones sencillas: Railway, Fly.io o Render con volumen, o cualquier VPS.
Con Docker: `docker build -t upg-api . && docker run -p 3000:3000 -v upg-data:/data -e ADMIN_KEY=... -e ALLOWED_ORIGINS=https://tu-dominio.com upg-api`.
Sirve siempre por **HTTPS**, y haz copias periódicas del archivo `.sqlite`.

Variables de entorno: ver `.env.example`.

## Seguridad y privacidad
- La `ADMIN_KEY` solo se usa desde tu terminal/panel, nunca en el HTML público.
- Límite de 20 envíos/minuto por IP en el voto, y validación estricta de categorías/nominados.
- Los votos quedan asociados al código de cada persona (etiqueta que tú pones); quien tenga la `ADMIN_KEY` puede ver el CSV con quién votó qué. Si prefieres votos anónimos, se puede cambiar.

## Nota para Windows
En PowerShell, `curl` es un alias de otro comando: usa `curl.exe`, y las variables se escriben `$env:ADMIN_KEY` y `$API`
(en vez de `$ADMIN_KEY`). Es más cómodo probar la API con Postman o Insomnia, o con `Invoke-RestMethod`.
