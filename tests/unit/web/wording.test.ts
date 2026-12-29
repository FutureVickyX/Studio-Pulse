/**
 * What people read in the web app says nothing of what it is built with. Looks at every sentence
 * in the source: text between tags, and strings with a space in them.
 */

import { readFileSync, readdirSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';
import { expect, it } from 'vitest';

const ROOT = fileURLToPath(new URL('../../../apps/web/src/', import.meta.url));
const MACHINERY = /supabase|postgres|database|migration|scheduler|payload|metadata|\bphase \d|\bVITE_|\.(md|tsx?|sql|env)\b|\b(sql|rpc|rls|jwt|api|env|uuid)\b/i;
/** Written to the browser's console for whoever sets the app up, never to the page. */
const CONSOLE_ONLY = ['lib/supabase.ts'];

function sentences(file: string): string[] {
  const source = ts.createSourceFile(file, readFileSync(ROOT + file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('x') ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isJsxText(node) || ts.isStringLiteralLike(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      const text = node.text.trim();
      if (text && (ts.isJsxText(node) || /\S\s+\S/.test(text))) found.push(text);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

it('no sentence names the machinery', () => {
  const files = readdirSync(ROOT, { recursive: true, encoding: 'utf8' }).map((name) => name.replaceAll('\\', '/'))
    .filter((name) => /\.tsx?$/.test(name) && !CONSOLE_ONLY.includes(name));
  expect(files.length).toBeGreaterThan(50);
  expect(files.flatMap((file) => sentences(file).filter((text) => MACHINERY.test(text)).map((text) => `${file}: ${text}`))).toEqual([]);
}, 30_000);
