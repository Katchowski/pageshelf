import {readFileSync, writeFileSync} from 'node:fs';
import {createHash} from 'node:crypto';

const read = file => readFileSync(new URL(`./src/${file}`, import.meta.url), 'utf8').replaceAll('\r\n','\n');
export function bundle(preview=false) {
  const js = [`'use strict';\nconst preview = ${preview};`, ...['catalog.js','app.js','reader.js'].map(read)].join('\n');
  if (/<\/script/i.test(js)) throw Error('Unexpected script boundary');
  const hash = createHash('sha256').update(js).digest('base64');
  const html = read('index.html').replace('<!-- styles -->', () => `<style>${read('style.css')}</style>`)
    .replace('<!-- app -->', () => `<script>${js}</script>`);
  return {hash,html};
}
if (import.meta.main) writeFileSync('preview.html', bundle(true).html, {mode:0o600});
