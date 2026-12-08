// Shape of a rendered test node, enough to walk up the tree to the RN Modal host that wraps it.
export type RenderedNode = { props: Record<string, unknown>; parent: RenderedNode | null };

// Returns the props of the RN Modal host around a rendered node, so tests can call its native callbacks such as onRequestClose.
export function nativeModalPropsAround(node: RenderedNode): Record<string, unknown> {
  let current: RenderedNode | null = node;
  while (current && !('visible' in current.props)) {
    current = current.parent;
  }
  if (!current) throw new Error('No RN Modal wraps this node');
  return current.props;
}
