// Node core modules for Jest-only helpers. apps/expo's tsconfig does not load @types/node, so the modules are
// loaded with jest.requireActual and typed here with only the members the helpers use.

// Directory entry returned by readdirSync when withFileTypes is set.
export type NodeDirent = { name: string; isDirectory(): boolean };

// The part of the fs module used to read stylesheets and source files.
export type NodeFileSystem = {
  readFileSync(filePath: string, encoding: 'utf8'): string;
  readdirSync(directory: string, options: { withFileTypes: true }): NodeDirent[];
};

// The part of the path module used to build absolute file paths.
export type NodePath = {
  basename(filePath: string): string;
  dirname(filePath: string): string;
  join(...segments: string[]): string;
  resolve(...segments: string[]): string;
};

// A require function bound to a file location, with resolve() following Node package resolution from that location.
export type NodeRequire = ((id: string) => unknown) & { resolve(id: string): string };

// The part of the module core used to create a require function bound to a file location.
export type NodeModule = { createRequire(filename: string): NodeRequire };

export const nodeFileSystem = jest.requireActual<NodeFileSystem>('fs');
export const nodePath = jest.requireActual<NodePath>('path');
export const nodeModule = jest.requireActual<NodeModule>('module');
