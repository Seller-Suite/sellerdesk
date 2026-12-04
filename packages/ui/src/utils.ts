// Joins class name fragments into one space-separated string, splitting on whitespace and dropping empty entries.
export function joinClassNames(...classNames: (string | false | null | undefined)[]): string {
  return classNames
    .flatMap((className) => (className ? className.split(/\s+/) : []))
    .filter((className) => className.length > 0)
    .join(' ');
}

// Reports whether a class name string contains at least one of the candidate classes.
export function hasAnyClass(className: string | undefined, candidates: readonly string[]): boolean {
  if (!className) return false;
  return className.split(/\s+/).some((name) => candidates.includes(name));
}
