const KDS_GATEWAY_ORIGINS = new Set([
  'https://localhost:8443',
  'https://doughmeafavor.local:8443',
  'https://100.118.18.1:8443',
]);

if (KDS_GATEWAY_ORIGINS.has(window.location.origin)) {
  window.DMF_API_BASE_URL = window.location.origin;
  window.DMF_KDS_STATUS_WRITES_ENABLED = true;
} else if (window.location.port === '8443') {
  window.DMF_API_BASE_URL = window.location.origin;
  window.DMF_KDS_STATUS_WRITES_ENABLED = false;
}
