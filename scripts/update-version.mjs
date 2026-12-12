import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const forced = process.argv[2];
// A Release source archive already has matching native versions, channel and label.
const metadata = JSON.parse(await readFile(path.join(root, 'ui', 'build-info.json'), 'utf8').catch(()=>'{}'));
if (metadata.repository) {
  if (forced && forced !== metadata.version) throw new Error('已绑定 GitHub 的源码请通过 Actions 设置新版本。');
  console.log('Preserving GitHub release version',metadata.version);
  process.exit(0);
}
const pad = (n, width=2) => String(n).padStart(width, '0');
const format = d => `${pad(d.getFullYear() % 100)}.${pad(d.getMonth()+1)}.${pad(d.getDate())}.${pad(d.getHours())}${pad(d.getMinutes())}`;
let now = new Date(new Date().toLocaleString('en-US', { timeZone: 'Asia/Shanghai' }));
let version = forced || format(now);
if (!forced) {
  try {
    const previous = JSON.parse(await readFile(path.join(root, 'ui', 'build-info.json'), 'utf8')).version;
    if (/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(previous) && version <= previous) {
      const [yy, mm, dd, hm] = previous.split('.');
      const previousDate = new Date(2000 + Number(yy), Number(mm)-1, Number(dd), Number(hm.slice(0,2)), Number(hm.slice(2)));
      now = new Date(previousDate.getTime() + 60_000);
      version = format(now);
    }
  } catch {}
}
if (!/^\d{2}\.\d{2}\.\d{2}\.\d{4}$/.test(version)) {
  throw new Error(`版本号格式错误：${version}，应为 YY.MM.DD.HHmm`);
}
const indexPath = path.join(root, 'ui', 'index.html');
let html = await readFile(indexPath, 'utf8');
html = html.replace(/\n\s*<meta name="app-version" content="[^"]*">/g, '');
html = html.replace('<meta name="theme-color" content="#0b1220">', `<meta name="theme-color" content="#0b1220">\n  <meta name="app-version" content="${version}">`);
html = html.replace(/(<b id="appVersion">)[^<]*(<\/b>)/, `$1${version}$2`);

await writeFile(indexPath, html, 'utf8');
await writeFile(path.join(root, 'ui', 'build-info.json'), JSON.stringify({ version, generatedAt: now.toISOString(), format: 'YY.MM.DD.HHmm' }, null, 2) + '\n', 'utf8');
console.log(`WavePilot display version: ${version}`);
