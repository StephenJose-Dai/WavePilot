import { access, copyFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const local = path.join(root, 'ui', 'map-config.local.js');
const example = path.join(root, 'ui', 'map-config.example.js');

function credential(name) {
  const value = (process.env[name] || '').trim();
  // Reject copied URLs, quotes, whitespace and multiline values without echoing them.
  if (value && !/^[A-Za-z0-9_-]{1,256}$/.test(value)) {
    throw new Error('Invalid ' + name + '. Paste only the credential value in Actions Secrets.');
  }
  return value;
}

if (process.argv.includes('--from-actions')) {
  if (process.env.GITHUB_ACTIONS !== 'true') {
    throw new Error('The Actions flag is reserved for temporary GitHub runner checkouts.');
  }
  // Never reuse a previous run's config or follow a local file symlink.
  await rm(local, {force: true});
  const amapKey = credential('AMAP_KEY');
  const amapSecurityCode = amapKey ? credential('AMAP_SECURITY_CODE') : '';
  if (!amapKey && process.env.AMAP_SECURITY_CODE?.trim()) {
    console.warn('::warning::AMAP_SECURITY_CODE ignored because AMAP_KEY is missing.');
  }
  let service = credential('AMAP_WEB_SERVICE_KEY');
  if (service && service === amapKey) {
    console.warn('::warning::AMAP_WEB_SERVICE_KEY duplicates AMAP_KEY. Using AMAP_KEY once in Web Service mode.');
    service = '';
  }
  const config = JSON.stringify({amapKey, amapSecurityCode,...(service?{amapServiceKey:service}:{})});
  await writeFile(local, 'window.WAVEPILOT_MAP_CONFIG = Object.freeze(' + config + ');\n',
                  {mode: 0o600, flag: 'wx'});
  console.log(!amapKey ? '::warning::Map mode: AMap not configured (AMAP_KEY missing)' :
    amapSecurityCode ? 'Map mode: AMap JS API with security code' : 'Map mode: AMap Web Service (AMAP_KEY)');
} else {
  // Local builds keep the developer's private file. Never read arbitrary shell secrets.
  try { await access(local); }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    await copyFile(example, local);
    console.log('Created empty ui/map-config.local.js for local builds.');
  }
}
