// Props of DividerHandle: open state, the toggle callback, optional labels, and a className for the caller's placement.
export type DividerHandleProps = {
  isOpen: boolean;
  onToggle: () => void;
  hideLabel?: string;
  showLabel?: string;
  className?: string;
};
