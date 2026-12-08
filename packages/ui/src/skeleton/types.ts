// Placeholder widths: fractions of the parent, or block for a 40px square that matches the block height.
export type SkeletonWidth = 'full' | 'threeQuarters' | 'twoThirds' | 'half' | 'third' | 'block';

// Placeholder heights that follow the typography line heights; block is a 40px square for avatars.
export type SkeletonHeight = 'caption' | 'body' | 'title' | 'block';

// Corner radius: sm for text lines and cards, md for inputs, full for avatars and pills.
export type SkeletonRadius = 'sm' | 'md' | 'full';
