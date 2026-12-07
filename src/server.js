const { openDb } = require('./db');
const { createApp } = require('./app');
if (!process.env.ADMIN_KEY || process.env.ADMIN_KEY.length < 16) {
  console.error('Define ADMIN_KEY (mínimo 16 caracteres) en el entorno.'); process.exit(1);
}
const app = createApp(openDb());
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`UPG Awards API en http://localhost:${port}/api`));
