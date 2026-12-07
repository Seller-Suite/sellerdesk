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
const INLINE_CLASS_NAME_PATTERN = /\bclassName="([^"]*)"/g;
const KNOWN_UI_CLASSES = ['size-4', 'bg-primary'];
const KNOWN_INLINE_UI_CLASSES = ['motion-safe:animate-spin', 'min-h-12'];
const CONDITIONAL_UI_CLASSES = ['lg:text-label', 'placeholder:text-muted-foreground'];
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

// Lists TypeScript source and components under a directory.
function listTypeScriptFiles(directory: string): string[] {
  return nodeFileSystem.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const entryPath = nodePath.join(directory, entry.name);
    if (entry.isDirectory()) return listTypeScriptFiles(entryPath);
    return /\.tsx?$/.test(entry.name) ? [entryPath] : [];
  });
}

// Collects candidates from shared class constants and direct JSX className attributes.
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

  for (const filePath of listTypeScriptFiles(UI_SOURCE_ROOT)) {
    if (!filePath.endsWith('.tsx')) continue;
    const source = nodeFileSystem.readFileSync(filePath, 'utf8');
    for (const [, classes] of source.matchAll(INLINE_CLASS_NAME_PATTERN)) {
      classes
        ?.split(/\s+/)
        .filter(Boolean)
        .forEach((name) => classNames.add(name));
    }
  }

  return [...classNames].sort();
}

// Escapes a class name as Tailwind writes it in a selector: every character outside [A-Za-z0-9_-] gets a backslash.
function escapeCssSelector(className: string): string {
  return className.replace(/[^A-Za-z0-9_-]/g, (character) => `\\${character}`);
}

// Builds a regex for the CSS rule of one class: the selector must end at a name boundary and the block must hold a declaration.
function buildRuleExpression(className: string): RegExp {
  // Arbitrary-value classes such as h-[23px] are escaped too, so the escaped text is what the CSS contains.
  const cssSelector = escapeCssSelector(className);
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
  const candidates = [...new Set([...uiClassNames, ...CONDITIONAL_UI_CLASSES])];
  let compiledCss = '';

  beforeAll(async () => {
    compiledCss = await compileAppStylesheet(candidates);
  });

  it('reads known classes from shared constants and inline component styles', () => {
    expect(uiClassNames).toEqual(
      expect.arrayContaining([...KNOWN_UI_CLASSES, ...KNOWN_INLINE_UI_CLASSES])
    );
  });

  it.each(candidates)('emits a CSS rule with declarations for %s', (className) => {
    expect(buildRuleExpression(className).test(compiledCss)).toBe(true);
  });

  it('does not report a class that Tailwind does not generate', () => {
    expect(buildRuleExpression(NON_EXISTENT_CLASS).test(compiledCss)).toBe(false);
  });
});
