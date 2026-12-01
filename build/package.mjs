// Builds release/CMP-win32-x64/CMP.exe.  Run: npm run package
// (Options live here rather than on the command line because cmd.exe eats the
// "^" in regex arguments.)
import { packager } from '@electron/packager';
import fs from 'node:fs';
import path from 'node:path';

const [appPath] = await packager({
  dir: '.',
  name: 'CMP',
  executableName: 'CMP',
  platform: 'win32',
  arch: 'x64',
  icon: 'build/icon.ico',
  out: 'release',
  overwrite: true,
  asar: true,
  appVersion: '1.0.1',
  win32metadata: { ProductName: 'CMP', FileDescription: "CMP - Coy's Music Player", CompanyName: 'Coy' },
  // Paths are relative to the project root and start with "/".
  ignore: [/^\/release($|\/)/, /^\/build($|\/)/, /^\/bin($|\/)/, /^\/dist($|\/)/, /^\/CMP\.cmd$/, /^\/\.claude($|\/)/],
});

// Keep only the English UI locale (saves ~45 MB).
const loc = path.join(appPath, 'locales');
for (const f of fs.readdirSync(loc)) if (!/^en-US\.pak$/.test(f)) fs.rmSync(path.join(loc, f));
console.log('Built', path.join(appPath, 'CMP.exe'));
