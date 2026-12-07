# UPG Awards – API gratuita en Cloudflare (Workers + D1)

Mismo backend que la versión Express (misma API, mismo contrato para el frontend), pero pensado para
**funcionar gratis y sin servidor que se "duerma"**:

- **Frontend** → GitHub Pages (gratis, estático).
- **API** → Cloudflare Workers (gratis, no se apaga ni tiene arranque en frío).
- **Base de datos** → Cloudflare D1 (SQLite gestionado, gratis, con copias de 7 días).

No hace falta tarjeta de crédito. Cuenta gratuita en <https://dash.cloudflare.com/sign-up>.

## Despliegue paso a paso (Windows PowerShell)

Requiere Node.js 20 o superior. En la carpeta del proyecto:

```powershell
npm install
npx wrangler login                       # abre el navegador para autorizar tu cuenta de Cloudflare
npx wrangler d1 create upg-awards        # muestra un "database_id": cópialo
```

1. Abre `wrangler.toml` y pega el `database_id` en su sitio.
2. En el mismo archivo, cambia `ALLOWED_ORIGINS` por tu dominio de GitHub Pages, **solo el origen**:
   `https://TU_USUARIO.github.io` (sin la ruta del repositorio ni barra final).

```powershell
npx wrangler d1 migrations apply upg-awards --remote            # crea las tablas
npx wrangler d1 execute upg-awards --remote --file=seed.sql     # carga las 14 categorías y las ediciones 1 y 2
npx wrangler secret put ADMIN_KEY                                # pega una clave larga y aleatoria (mínimo 16 caracteres)
npx wrangler deploy                                              # publica la API
```

`deploy` te muestra la URL, algo como `https://upg-awards-api.TU-SUBDOMINIO.workers.dev`.
Comprueba que funciona abriendo `https://upg-awards-api.TU-SUBDOMINIO.workers.dev/api/editions/current` en el navegador.
Esa URL + `/api` es la constante `API` que usa el frontend.

El `seed.sql` se puede volver a ejecutar sin duplicar nada ni pisar los cambios que hagas después.

## Probar en local (opcional)

```powershell
Copy-Item .dev.vars.example .dev.vars
npx wrangler d1 migrations apply upg-awards --local
npx wrangler d1 execute upg-awards --local --file=seed.sql
npm run dev        # http://localhost:8787/api
npm test           # tests automáticos
```

## Administración desde PowerShell

```powershell
$API = "https://upg-awards-api.TU-SUBDOMINIO.workers.dev/api"
$H   = @{ "X-Admin-Key" = "TU_ADMIN_KEY"; "Content-Type" = "application/json" }

# Ver la edición completa (con ids de categorías y nominados)
Invoke-RestMethod "$API/admin/editions/tercera-edicion" -Headers $H | ConvertTo-Json -Depth 6

# Sustituir un nominado de ejemplo por uno real
Invoke-RestMethod "$API/admin/nominees/1" -Method Patch -Headers $H -Body '{"name":"Marti","photoUrl":"https://tu-sitio/fotos/marti.jpg"}'

# Añadir nominado / nueva categoría
Invoke-RestMethod "$API/admin/categories/3/nominees" -Method Post -Headers $H -Body '{"name":"Gerytuber"}'
Invoke-RestMethod "$API/admin/editions/tercera-edicion/categories" -Method Post -Headers $H -Body '{"title":"Fichaje del año","description":"...","icon":"⚽"}'

# Generar códigos de voto (uno por persona, máx. 200 por llamada)
Invoke-RestMethod "$API/admin/editions/tercera-edicion/codes" -Method Post -Headers $H -Body '{"labels":["Marti","Mate","Dufac"]}'

# Quién ha votado / resultados privados / CSV
Invoke-RestMethod "$API/admin/editions/tercera-edicion/codes" -Headers $H
Invoke-RestMethod "$API/admin/editions/tercera-edicion/results" -Headers $H | ConvertTo-Json -Depth 6
Invoke-WebRequest "$API/admin/editions/tercera-edicion/export.csv" -Headers $H -OutFile votos.csv

# Cerrar y publicar resultados
Invoke-RestMethod "$API/admin/editions/tercera-edicion" -Method Patch -Headers $H -Body '{"status":"closed","resultsPublic":true}'
# Fijar un ganador a mano (empates o ediciones antiguas)
Invoke-RestMethod "$API/admin/categories/3" -Method Patch -Headers $H -Body '{"winner":"Gerytuber"}'

# Borrar los votos de prueba antes de abrir al público
Invoke-RestMethod "$API/admin/editions/tercera-edicion/ballots" -Method Delete -Headers $H

# Edición nueva
Invoke-RestMethod "$API/admin/editions" -Method Post -Headers $H -Body '{"slug":"cuarta-edicion","name":"Cuarta edición"}'
Invoke-RestMethod "$API/admin/editions/cuarta-edicion" -Method Patch -Headers $H -Body '{"status":"open","isCurrent":true}'
```
(También vale Postman o Insomnia con la cabecera `X-Admin-Key`.)
Los endpoints admin completos están en el README de la versión Express; son exactamente los mismos.

## Que siga gratis "para siempre": lo que debes saber

- Cloudflare indica que el plan Workers Free incluirá siempre D1 gratis. Desde el 1 de septiembre de 2026, si se superan los
  límites diarios de lecturas/escrituras, **las consultas fallan hasta medianoche UTC** (no se cobra y los datos no se tocan).
  Para unos premios entre amigos sobra de largo, pero mira los números actuales en la página de precios de D1.
- Las condiciones de cualquier plan gratuito pueden cambiar. Por eso **haz una copia cuando termine la votación**:
  `npx wrangler d1 export upg-awards --remote --output=backup.sql`
  (el archivo `.sql` te lo quedas tú; además D1 guarda 7 días de recuperación a un punto en el tiempo).
- Esta versión no tiene limitador de peticiones por IP: la protección son los **códigos de voto**. Si pones `requireCode: false`
  (votación abierta), cualquiera podría meter votos en masa; para votaciones abiertas conviene añadir
  Cloudflare Turnstile o reglas de limitación en el panel de Cloudflare.
- La `ADMIN_KEY` vive como *secret* de Cloudflare: no está en el código ni en GitHub. Nunca la pongas en el HTML.
- Los votos quedan asociados al código de cada persona; quien tenga la `ADMIN_KEY` puede ver quién votó qué.
