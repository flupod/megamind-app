import { spawn } from 'node:child_process';
import path from 'node:path';
import { startServer } from './server.mjs';
import { doctor } from './provider.mjs';

if (Number(process.versions.node.split('.')[0]) < 22) {
  console.error('MegaMind requires Node.js 22 or newer.');
  process.exitCode = 1;
} else if (process.argv.includes('--doctor')) {
  for (const [name, item] of Object.entries(await doctor())) {
    console.log(name + ' — ' + (item.installed ? item.version : 'CLI unavailable') + '. ' + item.authentication + '.');
  }
} else {
  const app = await startServer({ demo: process.argv.includes('--demo') });
  console.log('\n  MegaMind workspace is running.\n');
  console.log('  ' + app.url);
  console.log('\n  Open this local URL in a browser. Press Ctrl+C to stop.\n');
  if (!process.argv.includes('--no-open')) {
    const command = process.platform === 'win32' ? path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'rundll32.exe')
      : process.platform === 'darwin' ? '/usr/bin/open' : 'xdg-open';
    const args = process.platform === 'win32' ? ['url.dll,FileProtocolHandler', app.url] : [app.url];
    const browser = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    browser.on('error', () => { /* The local URL is already printed above. */ });
    browser.unref();
  }
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    await app.close();
  };
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
}
