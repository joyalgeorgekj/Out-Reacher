// Chrome and Firefox declare the background script differently, so Firefox gets its own copy
import fs from 'node:fs';
fs.rmSync('dist-firefox', { recursive: true, force: true });
fs.cpSync('extension', 'dist-firefox', { recursive: true });
const manifest = JSON.parse(fs.readFileSync('dist-firefox/manifest.json', 'utf8'));
manifest.background = { scripts: ['background.js'] };
fs.writeFileSync('dist-firefox/manifest.json', JSON.stringify(manifest, null, 2));
console.log('Firefox build is in dist-firefox/');
