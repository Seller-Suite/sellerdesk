import { useToast } from '@repo/ui';

// Returns a function that tells the person a feature is coming soon, for navigation entries and buttons whose screens are not built yet.
export function useComingSoon(): (message: string) => void {
  const { showToast } = useToast();

  return (message) => {
    showToast({ message, tone: 'info' });
  };
}
