// Key under which the chosen light/dark mode is saved (SecureStore keys allow letters, digits, "." "-" "_").
export const THEME_MODE_STORAGE_KEY = 'sellerdesk.themeMode';

// Runs in <head> before first paint so the saved web theme is applied without a flash of the system theme.
export const THEME_PREPAINT_SCRIPT = `try{var m=window.localStorage.getItem('${THEME_MODE_STORAGE_KEY}');if(m==='light'||m==='dark'){document.documentElement.dataset.theme=m}}catch(e){}`;
