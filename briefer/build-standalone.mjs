// Static build for the briefer's own Vercel project.
// The original dashboard can continue serving briefer/index.html unchanged.
import { copyFile, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const source = dirname(fileURLToPath(import.meta.url));
const repo = dirname(source);
const out = join(source, 'dist');
const assets = [
  'briefer/app.js',
  'briefer/accounts.mjs',
  'briefer/briefer.css',
  'briefer/calendar.mjs',
  'briefer/entry.mjs',
  'briefer/report.mjs',
  'briefer/views.mjs',
  'scheduler/public/vendor/supabase.js',
];

const config = await readFile(join(repo, 'scheduler/public/config.js'), 'utf8');
const publicKey = config.match(/supabasePublishableKey\s*:\s*['"](sb_publishable_[a-zA-Z0-9_-]+)['"]/);
const url = config.match(/supabaseUrl\s*:\s*['"](https:\/\/[a-z0-9]+\.supabase\.co)['"]/);
if (!publicKey || !url) throw new Error('Missing public Scheduler configuration.');

const page = (await readFile(join(source, 'index.html'), 'utf8'))
  .replaceAll('href="../"', 'href="https://nmrbc.vercel.app/"')
  .replace('href="./briefer.css"', 'href="/briefer/briefer.css"')
  .replace('src="./app.js"', 'src="/briefer/app.js"')
  .replace('src="../scheduler/public/config.js"', 'src="/scheduler/public/config.js"');
if (!page.includes(url[1]) || !page.includes('src="/briefer/app.js"')) {
  throw new Error('Check the briefer entry point and allowed Supabase origin.');
}

await rm(out, { recursive: true, force: true });
await mkdir(join(out, 'briefer'), { recursive: true });
await mkdir(join(out, 'scheduler/public/vendor'), { recursive: true });
for (const file of assets) await copyFile(join(repo, file), join(out, file));
// Pass only the two public settings needed by the client.
const settings = { supabaseUrl: url[1], supabasePublishableKey: publicKey[1] };
await writeFile(join(out, 'scheduler/public/config.js'),
  'window.SCHEDULER_CONFIG = Object.freeze(' + JSON.stringify(settings) + ');\n');
for (const entry of ['index.html', 'briefer/index.html']) {
  await writeFile(join(out, entry), page);
}
