import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createRequire } from 'node:module';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createAjv, FS_GLOBS, FS_KINDS, FS_SCHEMA_DIR, FS_VERSION, fsSchemaPath, lib, ROOT, type FsKind } from './helpers';
import { SCHEMA_BASE_URL } from '../src/lib/site';
import { writeSchemas } from '../scripts/generate-schemas.mjs';

const yaml: { load(text: string): unknown } = createRequire(import.meta.url)('js-yaml');

const FIXTURES = path.join(ROOT, 'test', 'fixtures', 'fs', FS_VERSION);
const kindsMatching = (rel: string): FsKind[] => FS_KINDS.filter((k) => path.matchesGlob(rel, FS_GLOBS[k]));

let tmp: string;
const servedBytes = (kind: FsKind) => fs.readFileSync(path.join(tmp, 'public', fsSchemaPath(kind)));
const published = (kind: FsKind) => JSON.parse(servedBytes(kind).toString('utf8')) as Record<string, unknown>;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fs-schemas-'));
  writeSchemas({ publicDir: path.join(tmp, 'public'), schemaOutDir: path.join(tmp, 'schemas') });
});

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

it('keeps one schema per documented file kind in schemas/draft-07/v3.0.0/fs/', () => {
  expect(fs.readdirSync(FS_SCHEMA_DIR).sort()).toEqual(FS_KINDS.map((k) => `${k}.json`).sort());
});

it.each(FS_KINDS)('serves %s.json byte for byte from schemas/draft-07/v3.0.0/fs/', (kind) => {
  expect(servedBytes(kind).equals(fs.readFileSync(path.join(FS_SCHEMA_DIR, `${kind}.json`)))).toBe(true);
  expect(published(kind).$schema).toBe('http://json-schema.org/draft-07/schema#');
});

it("keeps the fs/ schemas out of the v3.0.0 collection schema's definitions", () => {
  const dir = path.dirname(FS_SCHEMA_DIR);
  const compiled = lib.compile(path.join(dir, 'collection.json'), dir, 'draft-07');
  expect(Object.keys(compiled.definitions ?? {})).not.toContain('undefined');
  expect(JSON.parse(fs.readFileSync(path.join(dir, 'collection.json'), 'utf8')).definitions).toEqual(compiled.definitions);
});

it('covers every documented glob with at least one fixture, each fixture matching exactly one', () => {
  const fixtures = fixtureFiles();
  const matched = new Set<FsKind>();
  for (const rel of fixtures) {
    const kinds = kindsMatching(rel);
    expect(kinds).toHaveLength(1);
    matched.add(kinds[0]);
  }
  expect(matched).toEqual(new Set(FS_KINDS));
});

describe.each(fixtureFiles().map((rel) => ({ rel })))('$rel', ({ rel }) => {
  const kind = kindsMatching(rel)[0];

  it('declares, in its modeline, the schema its file name selects', () => {
    const text = fs.readFileSync(path.join(FIXTURES, rel), 'utf8');
    const firstLine = text.split('\n')[0];
    expect(firstLine).toBe(`# yaml-language-server: $schema=${SCHEMA_BASE_URL}${fsSchemaPath(kind)}`);
  });

  it('validates against that schema with the repo Ajv 6', () => {
    const text = fs.readFileSync(path.join(FIXTURES, rel), 'utf8');
    const validate = createAjv('draft-07').compile(published(kind)) as (data: unknown) => boolean;
    expect(validate(yaml.load(text))).toBe(true);
  });
});

const WRONG: Record<FsKind, object> = {
  definition: { $kind: 'folder', name: 'Users' },
  request: { $kind: 'collection', name: 'Users' },
  example: { $kind: 'http-example', name: 'Created' },
  message: { $kind: 'websocket-message', name: 'Hello' },
};

it.each(FS_KINDS)('%s.json rejects a file of the wrong shape', (kind) => {
  const validate = createAjv('draft-07').compile(published(kind)) as (data: unknown) => boolean;
  expect(validate(WRONG[kind])).toBe(false);
});

it('definition.json accepts a minimal { $kind: collection, name } (anyOf, not oneOf)', () => {
  const validate = createAjv('draft-07').compile(published('definition')) as (data: unknown) => boolean;
  expect(validate({ $kind: 'collection', name: 'Test' })).toBe(true);
});

it('definition.json rejects collection-only variables mixed with folder-only order', () => {
  const validate = createAjv('draft-07').compile(published('definition')) as (data: unknown) => boolean;
  expect(validate({ $kind: 'collection', name: 'X', variables: [], order: 1 })).toBe(false);
});

function fixtureFiles(): string[] {
  const files: string[] = [];
  const walk = (dir: string, base: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const rel = path.join(base, entry.name);
      if (entry.isDirectory()) {
        walk(path.join(dir, entry.name), rel);
      } else if (entry.name.endsWith('.yaml') || entry.name.endsWith('.yml')) {
        files.push(rel);
      }
    }
  };
  walk(FIXTURES, '');
  return files.sort();
}
