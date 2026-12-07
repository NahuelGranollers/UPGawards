// Carga los datos iniciales tomados del HTML. Seguro de repetir: no duplica si la edición ya existe.
const { openDb } = require('./db');

const CATS = [
  ['Estafador del año', 'Para quien mejor ha vendido humo este año.', '🕵️'],
  ['Bromista del año', 'La broma que todavía no hemos superado.', '🤡'],
  ['Borracho del año', 'Quien más ha puesto a prueba el hígado y la dignidad.', '🍻'],
  ['Desaparecido del año', 'Se le espera desde enero y aún no ha respondido.', '👻'],
  ['Rarito del año', 'Va a su aire y le da igual lo que piense el resto.', '🦄'],
  ['Virgen del año', 'Intacto, firme y sin arrepentimientos.', '😇'],
  ['Premio a las excusas', 'La excusa más creativa para no aparecer.', '🤥'],
  ['Premio al anfitrión', 'El que siempre abre su casa, aunque luego nadie recoja.', '🏠'],
  ['Pareja del año', 'El dúo que más ha dado que hablar.', '💞'],
  ['Premio al más tocapelotas', 'Lleva la contraria por deporte y sin descanso.', '😤'],
  ['Momento del año', 'La escena que no vamos a dejar de recordar.', '🎬'],
  ['SIMP del año', 'Quien más ha hecho por alguien que ni le hace caso.', '🥺'],
  ['Guarro del año', 'Deja un rastro por donde pasa.', '🐷'],
  ['Amigo del año', 'Siempre está, para lo bueno y para lo malo.', '🤝'],
];
const ED1 = [
  ['Premio al más correa', '🐕', 'Marti'], ['Premio al más intter', '💀', 'Gerytuber'],
  ['Premio al más tocapelotas', '😤', 'Gerytuber'], ['Premio a las excusas del año', '🤥', 'Dufac'],
  ['Premio al mejor informante', '🗣️', 'Fishker'], ['Premio al anfitrión del año', '🏠', 'Mate'],
  ['Premio al más farmer (voicechat)', '🎧', 'Glowik'],
];

function seed(db) {
  const exists = (slug) => db.prepare('SELECT 1 FROM editions WHERE slug = ?').get(slug);
  db.transaction(() => {
    if (!exists('tercera-edicion')) {
      const ed = db.prepare("INSERT INTO editions (slug, name, status, is_current, require_code) VALUES ('tercera-edicion','Tercera edición','open',1,1)").run().lastInsertRowid;
      CATS.forEach(([title, description, icon], i) => {
        const cid = db.prepare('INSERT INTO categories (edition_id,title,description,icon,position) VALUES (?,?,?,?,?)').run(ed, title, description, icon, i).lastInsertRowid;
        for (let n = 1; n <= 4; n++) { // PLACEHOLDERS: sustituir por los nominados reales vía API admin
          db.prepare('INSERT INTO nominees (category_id,name,position) VALUES (?,?,?)').run(cid, `${title === 'Pareja del año' ? 'Pareja' : 'Nominado'} ${n}`, n - 1);
        }
      });
    }
    if (!exists('primera-edicion')) {
      const ed = db.prepare("INSERT INTO editions (slug, name, status, results_public, require_code) VALUES ('primera-edicion','Primera edición','closed',1,1)").run().lastInsertRowid;
      ED1.forEach(([title, icon, winner], i) => db.prepare('INSERT INTO categories (edition_id,title,icon,position,winner_name) VALUES (?,?,?,?,?)').run(ed, title, icon, i, winner));
    }
    if (!exists('segunda-edicion')) {
      const ed = db.prepare("INSERT INTO editions (slug, name, status, results_public, require_code) VALUES ('segunda-edicion','Segunda edición','closed',1,1)").run().lastInsertRowid;
      for (let i = 1; i <= 4; i++) db.prepare('INSERT INTO categories (edition_id,title,position) VALUES (?,?,?)').run(ed, `Nombre del premio ${i}`, i - 1);
    }
  })();
}

module.exports = { seed };
if (require.main === module) { seed(openDb()); console.log('Seed completado.'); }
