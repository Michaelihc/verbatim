#!/usr/bin/env node
// Checks every pack in packs/index.json against CONTRIBUTING.md, and that sw.js precaches
// every shipped app file under an up-to-date version. Exits non-zero on problems.
// `--stamp` writes the version sw.js should have.

import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync, existsSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveMarks } from '../js/packs.js';

const root = join(fileURLToPath(import.meta.url), '..', '..');
const errors = [];
const warnings = [];
const err = m => errors.push(m);
const warn = m => warnings.push(m);

const index = JSON.parse(readFileSync(join(root, 'packs', 'index.json'), 'utf8'));
const packIds = new Set();
let total = 0;

for (const entry of index.packs) {
  const where = `packs/${entry.file}`;
  if (!existsSync(join(root, 'packs', entry.file))) { err(`${where}: listed in index.json but missing`); continue; }
  let pack;
  try { pack = JSON.parse(readFileSync(join(root, 'packs', entry.file), 'utf8')); }
  catch (e) { err(`${where}: invalid JSON (${e.message})`); continue; }
  if (pack.id !== entry.id) err(`${where}: id "${pack.id}" does not match index entry "${entry.id}"`);
  if (packIds.has(pack.id)) err(`${where}: duplicate pack id ${pack.id}`);
  packIds.add(pack.id);
  for (const f of ['title', 'subject', 'syllabus', 'kind']) if (!pack[f]) err(`${where}: missing "${f}"`);
  if (!['definition', 'equation', 'code'].includes(pack.kind)) err(`${where}: kind must be "definition", "equation" or "code"`);
  if (!Array.isArray(pack.units) || !pack.units.length) { err(`${where}: no units`); continue; }

  const unitIds = new Set();
  const itemIds = new Set();
  for (const unit of pack.units) {
    if (!unit.id || !unit.title) err(`${where}: unit without id/title`);
    if (unitIds.has(unit.id)) err(`${where}: duplicate unit id ${unit.id}`);
    if (unit.level !== undefined && !['AS', 'A2'].includes(unit.level)) err(`${where}: unit ${unit.id} level must be "AS" or "A2"`);
    unitIds.add(unit.id);
    for (const it of unit.items || []) {
      const at = `${where} ${it.id || '(no id)'}`;
      total++;
      for (const f of ['id', 'term', 'prompt', 'answer']) if (typeof it[f] !== 'string' || !it[f].trim()) err(`${at}: missing "${f}"`);
      if (itemIds.has(it.id)) err(`${at}: duplicate item id`);
      itemIds.add(it.id);
      if (!/^[a-z0-9]+(-[a-z0-9]+)*$/.test(it.id || '')) warn(`${at}: id should be kebab-case`);
      if (!Array.isArray(it.sources) || !it.sources.length) err(`${at}: needs at least one source`);
      for (const s of it.sources || []) if (!s.paper || !s.session) err(`${at}: source needs paper and session`);
      const a = it.answer || '';
      if (/[^\x20-\x7E\n]/.test(a)) err(`${at}: answer has non-ASCII characters: ${[...new Set(a.match(/[^\x20-\x7E\n]/g))].join(' ')}`);
      if (pack.kind !== 'code' && a.includes('\n')) err(`${at}: ${pack.kind} answers must be one line`);
      if (pack.kind === 'equation' && (typeof it.formula !== 'string' || !it.formula.trim())) err(`${at}: equation items need a "formula"`);
      if (pack.kind === 'code') {
        a.split('\n').forEach((line, n) => {
          if (/\s$/.test(line)) err(`${at}: trailing space on line ${n + 1}`);
          if (line.includes('\t')) err(`${at}: tab on line ${n + 1}`);
          const lead = line.match(/^ */)[0].length;
          if (lead % 4) warn(`${at}: indentation on line ${n + 1} is not a multiple of 4`);
        });
      }
      if (it.type !== undefined && !['definition', 'explain'].includes(it.type)) err(`${at}: type must be "definition" or "explain"`);
      if (it.marks !== undefined) {
        if (!Array.isArray(it.marks) || !it.marks.length) err(`${at}: "marks" must be a non-empty list of marks`);
        else for (const p of resolveMarks(a, it.marks, pack.kind).problems) err(`${at}: ${p}`);
      }
      if (a.length > 800) warn(`${at}: answer is ${a.length} characters; consider splitting`);
    }
  }
}

// Service worker shell list must cover every app file.
const sw = readFileSync(join(root, 'sw.js'), 'utf8').replace(/\r\n/g, '\n');
const listed = new Set([...sw.matchAll(/^\s*'([^']+)',?$/gm)].map(m => m[1]));
const walk = dir => readdirSync(dir).flatMap(n => {
  const p = join(dir, n);
  return statSync(p).isDirectory() ? walk(p) : [relative(root, p).split(sep).join('/')];
});
const shipped = ['index.html', 'manifest.webmanifest', ...['css', 'js', 'fonts', 'icons'].flatMap(d => walk(join(root, d)))];
for (const f of shipped) if (!listed.has(f)) err(`sw.js: SHELL does not list ${f}`);
for (const f of listed) if (f !== './' && !existsSync(join(root, f))) err(`sw.js: SHELL lists missing file ${f}`);

// The cache version is a hash of everything the service worker saves, and of sw.js itself, so
// installed copies update exactly when something they use has changed.
const VERSION_LINE = /^const VERSION = '([^']*)';$/m;
const isText = f => /\.(js|json|css|html|svg|webmanifest)$/.test(f);
function cacheVersion() {
  const hash = createHash('sha256');
  const add = (name, body) => hash.update(`${name}\0${body.length}\0`).update(body);
  // Line endings differ between checkouts, so they don't count.
  const text = s => Buffer.from(s.replace(/\r\n/g, '\n'));
  add('sw.js', text(sw.replace(VERSION_LINE, '')));
  const files = [...shipped, 'packs/index.json', ...index.packs.map(p => `packs/${p.file}`)];
  for (const f of files.filter(f => existsSync(join(root, f))).sort()) {
    const body = readFileSync(join(root, f));
    add(f, isText(f) ? text(body.toString('utf8')) : body);
  }
  return hash.digest('hex').slice(0, 10);
}
const version = cacheVersion();
if (!VERSION_LINE.test(sw)) err("sw.js: needs a line like const VERSION = '...';");
else if (VERSION_LINE.exec(sw)[1] !== version) {
  if (process.argv.includes('--stamp')) {
    writeFileSync(join(root, 'sw.js'), sw.replace(VERSION_LINE, `const VERSION = '${version}';`));
    console.log(`sw.js: version set to ${version}`);
  } else err('sw.js: VERSION is out of date, so installed copies would miss this change. Run: node tools/validate.mjs --stamp');
}

for (const w of warnings) console.warn(`warning: ${w}`);
for (const e of errors) console.error(`error: ${e}`);
console.log(`${index.packs.length} packs, ${total} items, ${errors.length} errors, ${warnings.length} warnings`);
process.exit(errors.length ? 1 : 0);
