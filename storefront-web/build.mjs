import { cp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.dirname(fileURLToPath(import.meta.url));
const output = path.join(root, 'dist');
const supabaseUrl = process.env.SUPABASE_URL?.trim().replace(/\/+$/, '');
const anonKey = process.env.SUPABASE_ANON_KEY?.trim();

if (!supabaseUrl || !anonKey) {
  throw new Error('Set SUPABASE_URL and SUPABASE_ANON_KEY before building the storefront.');
}

const parsedUrl = new URL(supabaseUrl);
if (parsedUrl.protocol !== 'https:' && !(parsedUrl.protocol === 'http:' && ['localhost', '127.0.0.1'].includes(parsedUrl.hostname))) {
  throw new Error('SUPABASE_URL must use HTTPS outside local development.');
}

await rm(output, { recursive: true, force: true });
await mkdir(output, { recursive: true });
for (const file of ['index.html', 'app.js', 'styles.css']) {
  await cp(path.join(root, file), path.join(output, file));
}
await writeFile(
  path.join(output, 'config.json'),
  JSON.stringify({ supabaseUrl, anonKey }),
);
