# UPG Awards – Requisitos e instrucciones para el frontend

Estado actual de `UPG_Awards_2026_1.html`: categorías y nominados están **escritos a mano** en el
código (array `cats`, 4 nominados ficticios por categoría) y el voto se "envía" abriendo un `mailto:`.
Para conectarlo al backend hay que cambiar tres cosas: **leer** los datos de la API, **identificar** a
quien vota y **enviar** los votos por `fetch`.

## 0. Publicar el HTML en GitHub Pages

1. Crea un repositorio **público** en GitHub y sube el HTML con el nombre `index.html`.
2. *Settings → Pages → Build and deployment → Deploy from a branch → `main` / `(root)`*. En un minuto estará en
   `https://TU_USUARIO.github.io/NOMBRE_DEL_REPO/`.
3. En el backend, `ALLOWED_ORIGINS` debe ser `https://TU_USUARIO.github.io` (solo el origen; sin `/NOMBRE_DEL_REPO` ni barra final).
   En la versión Cloudflare se cambia en `wrangler.toml` y se vuelve a ejecutar `npx wrangler deploy`.
4. En el HTML, `var API = 'https://upg-awards-api.TU-SUBDOMINIO.workers.dev/api';`
5. Enlace para cada persona: `https://TU_USUARIO.github.io/NOMBRE_DEL_REPO/?code=K7QF-M3XA#votar`
   (el código va antes del `#`). Como el repositorio es público, nada secreto puede ir en el HTML.

## 1. Requisitos

1. **URL base de la API**, p. ej. `https://api.tu-dominio.com/api` (definirla en una sola constante).
2. **CORS**: el dominio donde se aloje el HTML debe estar en `ALLOWED_ORIGINS` del backend. Sin eso el navegador bloqueará las llamadas.
3. **HTTPS** en ambos lados (si el HTML va por HTTPS y la API por HTTP, el navegador la bloquea).
4. **Códigos de voto**: el backend (por defecto) exige un código por persona. Genéralos con `POST /admin/editions/:slug/codes` y repártelos. Se pueden mandar como enlace `https://tu-sitio/#votar` + que la persona lo escriba, o como `?code=K7QF-M3XA` en la URL (el JS lo lee y lo guarda).
5. **El frontend NO debe tener ninguna lógica fija de categorías/nominados**: todo viene de `GET /editions/current`.
6. **Nunca** poner la `ADMIN_KEY` en el HTML.

## 2. Contrato de la API pública

Todas las respuestas son JSON. Errores: `{ "error": { "code": "...", "message": "texto para mostrar" } }`.

| Método y ruta | Uso |
|---|---|
| `GET /editions` | Lista de ediciones (para "Ediciones anteriores"). |
| `GET /editions/current` | Edición activa con categorías y nominados. |
| `GET /editions/:slug` | Cualquier edición (anteriores, con ganadores). |
| `GET /editions/:slug/ballot` + cabecera `X-Voter-Key` | Votos ya enviados por esa persona (para rellenar al volver). |
| `POST /editions/:slug/ballot` | Enviar o **reemplazar** votos. |
| `GET /editions/:slug/results` | Resultados (solo si el admin los hizo públicos; si no, 403). |

### `GET /editions/current`
```json
{
  "slug": "tercera-edicion", "name": "Tercera edición", "status": "open", "requireCode": true,
  "categories": [
    { "id": 1, "title": "Estafador del año", "description": "Para quien mejor…", "icon": "🕵️", "winner": null,
      "nominees": [ { "id": 1, "name": "Nominado 1", "photoUrl": null }, … ] },
    …
  ]
}
```
- Usa `status`: si no es `"open"`, muestra "La votación está cerrada" y deshabilita el voto.
- `photoUrl` puede ser `null` → mantén el placeholder "Foto" actual (`.ph`); si hay URL, pinta `<img>`.
- Las categorías ya vienen ordenadas; el número de nominados por categoría **puede variar** (no asumas 4).
- En ediciones cerradas, `winner` trae el ganador (o `null` si no hay/empate).

### `POST /editions/:slug/ballot`
```json
{ "voterKey": "K7QF-M3XA", "votes": [ { "categoryId": 1, "nomineeId": 3 }, { "categoryId": 2, "nomineeId": 8 } ] }
```
- Se puede enviar **solo parte** de las categorías (tu botón "Enviar mis votos ahora").
- Volver a enviar **sustituye** la papeleta anterior (permite cambiar de opinión mientras esté abierta).
- Respuestas: `201` primera vez, `200` si reemplaza → `{ "ok": true, "saved": 2, "replaced": false }`.

| HTTP | `error.code` | Qué mostrar |
|---|---|---|
| 400 | `bad_request`, `invalid_nominee` | "Algo ha cambiado, recarga la página" (y volver a pedir `/editions/current`). |
| 401 | `invalid_code`, `voter_required`, `invalid_voter` | "Código no válido" y volver a pedirlo. |
| 409 | `voting_closed` | "La votación ya está cerrada". |
| 429 | `rate_limited` | "Demasiados intentos, espera un minuto". |
| 5xx / sin red | — | "No se pudo enviar. Inténtalo de nuevo" **sin perder los votos de pantalla**. |

## 3. Cambios concretos en el HTML

### 3.1 Pantalla de voto: pedir el código
Añade, dentro de `#vote-view` y antes de `#nominees`, un campo (se muestra solo si `requireCode`):
```html
<div id="codebox" hidden>
  <label for="code">Tu código de voto</label>
  <input id="code" autocomplete="off" autocapitalize="characters" placeholder="XXXX-XXXX">
</div>
```

### 3.2 Sustituir el script de votación
Reemplaza el segundo `<script>` (el que empieza con `var root=…, body=…, send=…`) conservando el tema y el
enrutado por hash. Lo que cambia es **de dónde salen `cats` y los nominados** y **cómo se envía**:

```js
var API = 'https://api.tu-dominio.com/api';           // ← tu URL
var edition = null, cats = [], i = 0, votes = {};     // votes[categoryId] = nomineeId
var codeEl = document.getElementById('code'), codeBox = document.getElementById('codebox');

async function api(path, opts) {
  var r = await fetch(API + path, opts);
  var data = await r.json().catch(function () { return {}; });
  if (!r.ok) { var e = new Error((data.error && data.error.message) || 'Error de red'); e.code = data.error && data.error.code; e.status = r.status; throw e; }
  return data;
}
function voterKey() { return (codeEl.value || localStorage.getItem('upg-voter-key') || '').trim(); }

async function loadEdition() {
  edition = await api('/editions/current');
  cats = edition.categories;
  codeBox.hidden = !edition.requireCode;
  // código por URL: https://tu-sitio/?code=K7QF-M3XA#votar
  var q = new URLSearchParams(location.search).get('code');
  if (q) localStorage.setItem('upg-voter-key', q.toUpperCase());
  codeEl.value = localStorage.getItem('upg-voter-key') || '';
  renderCards();            // ver 3.3
  if (voterKey()) await loadMyBallot().catch(function () {});
  render();
  if (edition.status !== 'open') { msg.textContent = 'La votación está cerrada.'; send.disabled = true; finish.hidden = true; }
}
async function loadMyBallot() {
  var b = await api('/editions/' + edition.slug + '/ballot', { headers: { 'X-Voter-Key': voterKey() } });
  b.votes.forEach(function (v) { votes[v.categoryId] = v.nomineeId; });
}

// render(): mismo código que ahora, pero con datos de la API
function render() {
  var c = cats[i];
  title.textContent = c.title;
  step.textContent = 'Categoría ' + (i + 1) + ' de ' + cats.length;
  var h = '<legend>Nominados</legend>';
  c.nominees.forEach(function (n) {
    var photo = n.photoUrl ? '<img class="ph" src="' + encodeURI(n.photoUrl) + '" alt="">' : '<span class="ph">Foto</span>';
    h += '<label class="opt"><input type="radio" name="nominado" value="' + n.id + '"' + (votes[c.id] === n.id ? ' checked' : '') + '>' + photo + '<span></span></label>';
  });
  fs.innerHTML = h;
  c.nominees.forEach(function (n, k) { fs.querySelectorAll('label.opt span:last-child')[k].textContent = n.name; }); // textContent: evita inyección HTML
  send.disabled = !votes[c.id];
  back.hidden = i === 0;
  finish.hidden = Object.keys(votes).length === 0;
  send.textContent = i === cats.length - 1 ? 'Enviar mis votos' : 'Siguiente';
  window.scrollTo(0, 0);
}
fs.addEventListener('change', function (e) { votes[cats[i].id] = Number(e.target.value); send.disabled = false; finish.hidden = false; });

async function sendAll() {
  var list = Object.keys(votes).map(function (cid) { return { categoryId: Number(cid), nomineeId: votes[cid] }; });
  if (!list.length) return;
  if (edition.requireCode && !voterKey()) { msg.textContent = 'Introduce tu código de voto.'; codeEl.focus(); return; }
  send.disabled = finish.disabled = true; msg.textContent = 'Enviando…';
  try {
    var key = voterKey();
    var r = await api('/editions/' + edition.slug + '/ballot', {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ voterKey: key, votes: list })
    });
    localStorage.setItem('upg-voter-key', key.toUpperCase());
    msg.textContent = r.replaced ? '¡Votos actualizados!' : '¡Gracias! Tus votos se han guardado.';
  } catch (e) {
    msg.textContent = e.message;
    if (e.code === 'invalid_nominee') loadEdition();      // los datos cambiaron: recargar
  } finally { send.disabled = finish.disabled = false; }
}
```
Los listeners de `back`, `send` y `finish` se mantienen como ahora (`send` → siguiente o `sendAll`, `finish` → `sendAll`);
elimina la función `sendAll` antigua con `mailto:`.

Si no hay código en modo abierto (`requireCode: false`), genera un token aleatorio una vez
(`crypto.randomUUID()`), guárdalo en `localStorage` y envíalo como `voterKey`.

### 3.3 Tarjetas de categorías dinámicas
En la sección `#categorias`, borra los 14 `<li>` y deja `<ul class="cats" id="cats-list"></ul>`. Genera las tarjetas
tras cargar la edición (el HTML y las clases `.ico`, `h3`, `p` ya existen):
```js
function renderCards() {
  var ul = document.getElementById('cats-list'); ul.innerHTML = '';
  cats.forEach(function (c, idx) {
    var li = document.createElement('li');
    li.innerHTML = '<span class="ico" aria-hidden="true"></span><h3></h3><p></p>';
    li.querySelector('.ico').textContent = c.icon;
    li.querySelector('h3').textContent = c.title;
    li.querySelector('p').textContent = c.description;
    li.tabIndex = 0; li.setAttribute('role', 'link'); li.classList.add('in');
    function go() { i = idx; render(); location.hash = '#votar'; }
    li.addEventListener('click', go);
    li.addEventListener('keydown', function (e) { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); go(); } });
    ul.appendChild(li);
  });
}
```
Llama a `loadEdition()` al final del script (con `try/catch`; si falla, muestra "No se pudo cargar. Recarga la página").
Mientras carga, no permitas entrar a `#votar` (`cats` estaría vacío).

### 3.4 Ediciones anteriores (opcional pero recomendado)
Hoy `#ed1-view` y `#ed2-view` están escritas a mano. Con la API basta **una** vista genérica:
1. `GET /editions` → pinta una tarjeta por edición con `status === 'closed'` (enlace `#edicion-<slug>`).
2. Al entrar a `#edicion-<slug>`, `GET /editions/<slug>` y pinta cada `category` con `icon`, `title` y `Ganador: <winner o "por confirmar">`.
3. Adapta `mode()` para activar el modo de esa vista a partir de `location.hash.startsWith('#edicion-')`.

### 3.5 Detalles a tener en cuenta
- **Siempre `textContent`** (no `innerHTML`) para nombres/títulos que vienen de la API.
- IDs de categoría y nominado son **numéricos y estables**; guárdalos, no los textos (los textos pueden editarse).
- Tras un `400 invalid_nominee`, recarga la edición: el admin cambió nominados mientras la persona votaba.
- Cargar `/editions/current` en cada visita; no cachear datos de votación en `localStorage`.
- Guardar solo en `localStorage` el código de voto (`upg-voter-key`), nada más.
- Texto de confirmación: indica que puede **volver a entrar y cambiar** sus votos mientras la votación siga abierta.

## 4. Lista de comprobación
- [ ] `API` apunta a la URL real y el dominio del HTML está en `ALLOWED_ORIGINS`.
- [ ] Las tarjetas y nominados salen de `/editions/current` (cambia un nombre por API y comprueba que se refleja).
- [ ] Con código inválido aparece "Código de voto no válido".
- [ ] Enviar dos veces con el mismo código **reemplaza**, no duplica (`/admin/.../results`).
- [ ] Edición `closed` → mensaje de votación cerrada y botones desactivados.
- [ ] Probado en móvil (hay barra `stickyvote` y safe-areas ya en el CSS; no tocar).
- [ ] Antes de abrir al público: `DELETE /admin/editions/tercera-edicion/ballots` para borrar los votos de prueba.
