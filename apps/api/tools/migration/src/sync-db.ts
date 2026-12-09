/**
 * Conexión y flags comunes de los scripts sync-* (Gestión → tienda).
 *
 * OJO: TARGET_DB_URL del .env puede ser PROD. Para apuntar a otra base, pasarla por entorno
 * (gana sobre el .env). Los scripts muestran el ref del destino y --apply exige confirmarlo con
 * --confirm-target=<ref>.
 */
import { readFileSync } from 'fs';
import pg from 'pg';

export const APPLY = process.argv.includes('--apply');
/** Ensayo: escribe todo, verifica y termina en ROLLBACK. */
export const REHEARSE = process.argv.includes('--rehearse');
const INSECURE_TLS = process.argv.includes('--insecure-tls');
const CONFIRM_TARGET = process.argv
  .find((arg) => arg.startsWith('--confirm-target='))
  ?.slice('--confirm-target='.length);

/** Project ref de Supabase (usuario postgres.<ref> del pooler o host db.<ref>.supabase.co). */
export function dbRef(url: string): string {
  const parsed = new URL(url);
  const user = decodeURIComponent(parsed.username);
  return (
    user.match(/^[^.]+\.(.+)$/)?.[1] ??
    parsed.hostname.match(/^db\.([^.]+)\.supabase\.co$/)?.[1] ??
    `${parsed.hostname}${parsed.pathname}`
  );
}

/** Falla cerrado: sin CA no conecta, salvo --insecure-tls explícito. */
export function sslConfig(): pg.ClientConfig['ssl'] {
  const caFile = process.env.DATABASE_CA_CERT_FILE;
  if (caFile) return { ca: readFileSync(caFile, 'utf8'), rejectUnauthorized: true };
  if (INSECURE_TLS) {
    console.warn('⚠️  --insecure-tls: TLS cifrado pero SIN validar el certificado.');
    return { rejectUnauthorized: false };
  }
  throw new Error(
    'Falta DATABASE_CA_CERT_FILE (CA de Supabase) para validar TLS, o --insecure-tls.'
  );
}

/** El pooler de Supabase suele tardar más de 2s en la primera conexión de un proceso. */
export async function connect(url: string, ssl: pg.ClientConfig['ssl']): Promise<pg.Client> {
  for (let attempt = 1; ; attempt++) {
    const client = new pg.Client({ connectionString: url, ssl, connectionTimeoutMillis: 15000 });
    try {
      await client.connect();
      return client;
    } catch (error) {
      await client.end().catch(() => undefined);
      if (attempt >= 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 1000 * attempt));
    }
  }
}

/**
 * Lee SOURCE_DB_URL y TARGET_DB_URL, valida los flags y muestra origen y destino. Devuelve el
 * comando para aplicar. Con --apply exige --confirm-target=<ref del destino>.
 */
export function resolveDatabases(script: string) {
  const sourceUrl = process.env.SOURCE_DB_URL;
  const targetUrl = process.env.TARGET_DB_URL;
  if (!sourceUrl) throw new Error('Falta SOURCE_DB_URL (Valplas Gestión).');
  if (!targetUrl) throw new Error('Falta TARGET_DB_URL (tienda destino).');
  if (APPLY && REHEARSE) throw new Error('Usar --apply o --rehearse, no los dos.');

  const sourceRef = dbRef(sourceUrl);
  const targetRef = dbRef(targetUrl);
  if (sourceRef === targetRef) throw new Error('SOURCE_DB_URL y TARGET_DB_URL son la misma base.');

  console.log(
    APPLY
      ? '✍️  Modo APPLY: se escribe en la tienda'
      : REHEARSE
        ? '🧪 Ensayo: escribe todo y ROLLBACK al final'
        : '🔍 Dry-run: no se escribe nada'
  );
  console.log(`Origen  (Gestión, solo lectura): ${sourceRef}`);
  console.log(`Destino (tienda):                ${targetRef}`);

  const applyCommand = `bun run ${script} --apply --confirm-target=${targetRef}`;
  if (APPLY && CONFIRM_TARGET !== targetRef) {
    throw new Error(`Para escribir hay que confirmar el destino: --confirm-target=${targetRef}`);
  }
  return { sourceUrl, targetUrl, applyCommand };
}
