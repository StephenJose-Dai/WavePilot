// Local builds only: copy to ui/map-config.local.js. Keep this example empty.
// GitHub builds use AMAP_KEY and (when required) AMAP_SECURITY_CODE in Actions Secrets.
// Use an AMap Web Service key for static maps and reverse geocoding. Client credentials can be extracted from the app.
window.WAVEPILOT_MAP_CONFIG = Object.freeze({
  amapKey: '',
  amapSecurityCode: '' // Leave empty for Web Service keys.
});
