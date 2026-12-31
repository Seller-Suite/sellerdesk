/** The only template status the chooser lists; statuses are stored uppercase. */
export const APPROVED_TEMPLATE_STATUS = 'APPROVED';
/** The only channel type that has templates. */
export const TEMPLATE_CHANNEL_TYPE = 'whatsapp';
/** Longest preview text and button label returned to a client. */
export const PREVIEW_TEXT_MAX_LENGTH = 4096;
export const BUTTON_LABEL_MAX_LENGTH = 200;
export const BUTTON_TYPE_MAX_LENGTH = 40;
export const MAX_PREVIEW_BUTTONS = 10;
/** Upper bound on languages returned for the filter. */
export const MAX_LANGUAGES = 100;
/** Marker the send gate and this list both use for a template variable, such as {{1}}. */
export const TEMPLATE_SLOT_PATTERN = /\{\{\s*(\w+)\s*\}\}/g;
/** Cache policy of every reply on the private template read, refusals included. */
export const PRIVATE_NO_STORE_CACHE_CONTROL = 'private, no-store';
