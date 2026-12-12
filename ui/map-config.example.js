// Local builds only: copy to ui/map-config.local.js. Keep this example empty.
// GitHub builds use AMAP_KEY and (when required) AMAP_SECURITY_CODE in Actions Secrets.
// Use a dedicated AMap Web (JS API) key. Client credentials can be extracted from the app.
window.WAVEPILOT_MAP_CONFIG = Object.freeze({
  amapKey: '',
  amapSecurityCode: '' // Older JS API keys may work without a security code.
});
