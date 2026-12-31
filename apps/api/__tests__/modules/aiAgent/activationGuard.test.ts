import fs from 'node:fs';
import path from 'node:path';

const API_SRC = path.resolve(__dirname, '../../../src');
const AI_AGENT_DIR = path.join(API_SRC, 'modules/aiAgent');

/** Reads one source file under apps/api/src. */
const readSource = (relative: string) => fs.readFileSync(path.join(API_SRC, relative), 'utf8');

/** Strips line and block comments so a pattern check sees code, not prose. */
const withoutComments = (source: string) =>
  source.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');

describe('the provider transport is not activated', () => {
  it('leaves the composition root with no agent, so the route stays on 503', () => {
    const index = withoutComments(readSource('index.ts'));
    expect(index).toMatch(/createAiAgentRoutes\(\{[\s\S]*?\bagent:\s*null\b[\s\S]*?\}\)/);
    expect(index).not.toMatch(/providerTransport|createTransportAgentProvider/);
    expect(index).not.toMatch(/createAgentHistoryReader|createAgentCatalogResolver/);
  });

  it('is imported by nothing in the application source, only by tests', () => {
    const importers: string[] = [];
    /** Visits every source file under a directory and records those that mention the adapter. */
    const walk = (directory: string) => {
      for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
        const full = path.join(directory, entry.name);
        if (entry.isDirectory()) {
          walk(full);
        } else if (
          entry.name.endsWith('.ts') &&
          entry.name !== 'providerTransport.ts' &&
          /providerTransport/.test(fs.readFileSync(full, 'utf8'))
        ) {
          importers.push(path.relative(API_SRC, full));
        }
      }
    };
    walk(API_SRC);
    expect(importers).toEqual([]);
  });
});

describe('the provider transport code has no way out of the process', () => {
  const files = ['providerTransport.ts', 'types.ts', 'constants.ts', 'contracts.ts'];

  it.each(files)(
    '%s contains no network, environment, credential, model or logging access',
    (file) => {
      const code = withoutComments(fs.readFileSync(path.join(AI_AGENT_DIR, file), 'utf8'));
      expect(code).not.toMatch(
        /\bfetch\s*\(|XMLHttpRequest|WebSocket|\bnode:(http|https|net|tls|dns|child_process)\b/
      );
      expect(code).not.toMatch(/process\.env|Bun\.env|import\.meta\.env/);
      expect(code).not.toMatch(/https?:\/\//);
      expect(code).not.toMatch(/api[-_ ]?key|bearer|authorization|secret|token/i);
      expect(code).not.toMatch(/console\.|logger/);
    }
  );

  it('imports nothing that can write: no database, no outbound sender, no order or stock module', () => {
    const code = fs.readFileSync(path.join(AI_AGENT_DIR, 'providerTransport.ts'), 'utf8');
    const imports = [...code.matchAll(/from '([^']+)'/g)].map((match) => match[1]);
    expect(imports.sort()).toEqual(['./constants', './contracts', './errors', './types']);
  });
});
