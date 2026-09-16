import postgres from 'postgres';
import fs from 'fs';

if (!process.env.DATABASE_URL && fs.existsSync('.env')) {
  const envContent = fs.readFileSync('.env', 'utf8');
  for (const line of envContent.split('\n')) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && trimmed.includes('=')) {
      const idx = trimmed.indexOf('=');
      const key = trimmed.slice(0, idx).trim();
      let val = trimmed.slice(idx + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      process.env[key] = val;
    }
  }
}

async function run() {
  const sql = postgres(process.env.DATABASE_URL);

  const row = await sql`SELECT * FROM os_notificacoes ORDER BY created_at DESC LIMIT 1`;
  console.log('Ultimo log gravado em os_notificacoes:');
  console.log(JSON.stringify(row, null, 2));

  await sql.end();
}

run().catch(console.error);
