// Genera seed.sql con los datos del HTML. IDs fijos + INSERT OR IGNORE => se puede ejecutar varias veces sin duplicar
// ni pisar los cambios que hayas hecho después por API.
import { writeFileSync } from 'node:fs';
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;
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
const out = [];
out.push(`INSERT OR IGNORE INTO editions (id, slug, name, status, is_current, results_public, require_code) VALUES (1,'tercera-edicion','Tercera edición','open',1,0,1);`);
out.push(`INSERT OR IGNORE INTO editions (id, slug, name, status, is_current, results_public, require_code) VALUES (2,'primera-edicion','Primera edición','closed',0,1,1);`);
out.push(`INSERT OR IGNORE INTO editions (id, slug, name, status, is_current, results_public, require_code) VALUES (3,'segunda-edicion','Segunda edición','closed',0,1,1);`);
let nid = 1;
CATS.forEach(([title, desc, icon], i) => {
  const cid = i + 1;
  out.push(`INSERT OR IGNORE INTO categories (id, edition_id, title, description, icon, position) VALUES (${cid},1,${q(title)},${q(desc)},${q(icon)},${i});`);
  for (let n = 1; n <= 4; n++) { // PLACEHOLDERS: sustituir por los nominados reales
    out.push(`INSERT OR IGNORE INTO nominees (id, category_id, name, position) VALUES (${nid++},${cid},${q((title === 'Pareja del año' ? 'Pareja ' : 'Nominado ') + n)},${n - 1});`);
  }
});
ED1.forEach(([title, icon, winner], i) =>
  out.push(`INSERT OR IGNORE INTO categories (id, edition_id, title, icon, position, winner_name) VALUES (${101 + i},2,${q(title)},${q(icon)},${i},${q(winner)});`));
for (let i = 1; i <= 4; i++)
  out.push(`INSERT OR IGNORE INTO categories (id, edition_id, title, position) VALUES (${200 + i},3,${q('Nombre del premio ' + i)},${i - 1});`);
writeFileSync(new URL('../seed.sql', import.meta.url), out.join('\n') + '\n');
console.log('seed.sql generado (' + out.length + ' sentencias)');
