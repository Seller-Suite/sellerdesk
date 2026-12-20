import { useScreenSize } from './useScreenSize';

// Keep the permanent sidebar and global header on laptop-sized windows.
export function useIsWideLayout(): boolean {
  return useScreenSize() === 'laptop';
}
