import { compile } from 'tailwindcss';

import { nodeFileSystem, nodeModule, nodePath, type NodeRequire } from './utils/nodeCore';

// Jest provides __dirname at runtime; it is declared here because apps/expo has no Node typings.
declare const __dirname: string;

type CompileOptions = NonNullable<Parameters<typeof compile>[1]>;
type LoadedPlugin = Awaited<ReturnType<NonNullable<CompileOptions['loadModule']>>>;

const APP_ROOT = nodePath.resolve(__dirname, '..');
const GLOBAL_CSS_PATH = nodePath.join(APP_ROOT, 'src', 'global.css');
const UI_SOURCE_ROOT = nodePath.resolve(APP_ROOT, '..', '..', 'packages', 'ui', 'src');
// Matches an exported *_CLASS or *_CLASSES constant and captures its initialiser up to the first semicolon.
const CLASS_CONSTANT_PATTERN = /export const \w*CLASSES?\b[^=]*=([\s\S]*?);/g;
const SINGLE_QUOTED_PATTERN = /'([^']*)'/g;
const KNOWN_UI_CLASSES = ['h-11', 'native:text-label-large', 'placeholder:text-muted'];
const NON_EXISTENT_CLASS = 'sd-not-a-real-class';

// Creates a require function bound to a directory so ids resolve the way Node resolves packages from that folder.
function createRequireFrom(directory: string): NodeRequire {
  return nodeModule.createRequire(nodePath.join(directory, 'resolver.js'));
}

// Loads a stylesheet imported by Tailwind (such as nativewind/theme) and returns its path and text.
async function loadStylesheet(id: string, base: string) {
  const filePath = createRequireFrom(base).resolve(id);
  return {
    path: filePath,
    base: nodePath.dirname(filePath),
    content: nodeFileSystem.readFileSync(filePath, 'utf8'),
  };
}

// Loads a @plugin entry (such as NativeWind's plugin) and returns its default export as the Tailwind plugin.
async function loadPlugin(id: string, base: string): Promise<LoadedPlugin> {
  const filePath = createRequireFrom(base).resolve(id);
  const pluginExports = createRequireFrom(base)(filePath) as { default?: LoadedPlugin['module'] };
  if (!pluginExports.default) throw new Error(`Plugin ${id} has no default export`);

  return { path: filePath, base: nodePath.dirname(filePath), module: pluginExports.default };
}

// Lists every .ts file under a directory, recursing into subfolders.
function listTypeScriptFiles(directory: string): string[] {
  return nodeFileSystem.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = nodePath.join(directory, entry.name);
    if (entry.isDirectory()) return listTypeScriptFiles(entryPath);
    return entry.name.endsWith('.ts') ? [entryPath] : [];
  });
}

// Returns the distinct class names written in packages/ui constants.ts files, from *_CLASS(ES) initialisers only.
function readUiClassNames(): string[] {
  const classNames = new Set<string>();
  const constantsFiles = listTypeScriptFiles(UI_SOURCE_ROOT).filter(
    (filePath) => nodePath.basename(filePath) === 'constants.ts'
  );

  for (const filePath of constantsFiles) {
    const source = nodeFileSystem.readFileSync(filePath, 'utf8');
    for (const constant of source.matchAll(CLASS_CONSTANT_PATTERN)) {
      const initialiser = constant[1] ?? '';
      for (const literal of initialiser.matchAll(SINGLE_QUOTED_PATTERN)) {
        (literal[1] ?? '')
          .split(/\s+/)
          .filter(Boolean)
          .forEach((name) => classNames.add(name));
      }
    }
  }

  return [...classNames].sort();
}

// Builds a regex for the CSS rule of one class: the selector must end at a name boundary and the block must hold a declaration.
function buildRuleExpression(className: string): RegExp {
  // Tailwind escapes ':' and '/' in selectors with a backslash, so the escaped text is what the CSS contains.
  const cssSelector = className.replace(/([:/])/g, '\\$1');
  const selectorPattern = cssSelector.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&');

  return new RegExp(`\\.${selectorPattern}(?![\\w-])[^{}]*\\{[^{}]*:[^{}]*\\}`);
}

// Compiles the real app stylesheet entry with Tailwind v4 and the NativeWind plugin, emitting CSS for the given classes.
async function compileAppStylesheet(classNames: string[]): Promise<string> {
  const source = nodeFileSystem.readFileSync(GLOBAL_CSS_PATH, 'utf8');
  const compiled = await compile(source, {
    base: nodePath.join(APP_ROOT, 'src'),
    loadModule: loadPlugin,
    loadStylesheet,
  });

  return compiled.build(classNames);
}

describe('global.css compiles the class names used by packages/ui', () => {
  const uiClassNames = readUiClassNames();
  let compiledCss = '';

  beforeAll(async () => {
    compiledCss = await compileAppStylesheet(uiClassNames);
  });

  it('reads a substantial class set from packages/ui constants', () => {
    expect(uiClassNames.length).toBeGreaterThan(50);
    expect(uiClassNames).toEqual(expect.arrayContaining(KNOWN_UI_CLASSES));
  });

  it.each(uiClassNames)('emits a CSS rule with declarations for %s', (className) => {
    expect(buildRuleExpression(className).test(compiledCss)).toBe(true);
  });

  it('does not report a class that Tailwind does not generate', () => {
    expect(buildRuleExpression(NON_EXISTENT_CLASS).test(compiledCss)).toBe(false);
  });
});
