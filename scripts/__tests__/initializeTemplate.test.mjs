import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

test('renames CSS package references without rewriting a matching at-rule', async (context) => {
  const workspace = await mkdtemp(path.join(tmpdir(), 'sellerdesk-initialize-'));
  context.after(() => rm(workspace, { recursive: true, force: true }));

  for (const file of [
    '.env.example',
    'AGENTS.md',
    'README.md',
    'package.json',
    'apps/expo/.maestro/smoke.yml',
    'apps/expo/app.config.ts',
    'scripts/initializeTemplate.mjs',
  ]) {
    const target = path.join(workspace, file);
    await mkdir(path.dirname(target), { recursive: true });
    await copyFile(path.join(root, file), target);
  }

  const themeManifest = path.join(workspace, 'packages/theme/package.json');
  await mkdir(path.dirname(themeManifest), { recursive: true });
  await writeFile(themeManifest, '{"name":"@scope/theme"}\n');

  const stylesheet = path.join(workspace, 'apps/expo/global.css');
  const scopeRule = '@scope (.card) { .title { color: red; } }';
  await writeFile(stylesheet, `@import '@scope/theme/theme.css';\n${scopeRule}\n`);

  await execFileAsync(
    process.execPath,
    ['scripts/initializeTemplate.mjs', '--yes', '--scope', '@acme'],
    {
      cwd: workspace,
    }
  );

  assert.equal(
    await readFile(stylesheet, 'utf8'),
    `@import '@acme/theme/theme.css';\n${scopeRule}\n`
  );
  assert.equal(JSON.parse(await readFile(themeManifest, 'utf8')).name, '@acme/theme');
});
