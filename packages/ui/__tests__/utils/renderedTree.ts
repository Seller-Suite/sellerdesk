// A host element in RNTL's toJSON output; props and children are read by the callers that need them.
export type RenderedHostNode = {
  children: unknown[] | null;
  props: Record<string, unknown>;
  type: string;
};

// Reports whether a value is a host element from the toJSON tree rather than text or null.
function isRenderedHostNode(value: unknown): value is RenderedHostNode {
  return typeof value === 'object' && value !== null && 'type' in value && 'props' in value;
}

// Walks a toJSON tree depth-first and returns, in document order, every host element the predicate accepts.
export function findRenderedNodes(
  tree: unknown,
  predicate: (node: RenderedHostNode) => boolean
): RenderedHostNode[] {
  if (Array.isArray(tree)) return tree.flatMap((child) => findRenderedNodes(child, predicate));
  if (!isRenderedHostNode(tree)) return [];

  const children = Array.isArray(tree.children) ? tree.children : [];
  const matches = predicate(tree) ? [tree] : [];
  return [...matches, ...children.flatMap((child) => findRenderedNodes(child, predicate))];
}
