// Extra touch area around the label-row link so the 19px text becomes a target of at least 44px.
export const PASSWORD_LABEL_TOGGLE_HIT_SLOP = { top: 13, bottom: 13, left: 12, right: 0 } as const;

// Accessible names for the label-row link: pressing it reveals or hides the password.
export const PASSWORD_LABEL_TOGGLE_SHOW_NAME = 'Show password';
export const PASSWORD_LABEL_TOGGLE_HIDE_NAME = 'Hide password';
