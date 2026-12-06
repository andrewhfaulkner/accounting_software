window.versaUi = {
  today() {
    return new Date().toISOString().slice(0, 10);
  },
  $(id) {
    return document.getElementById(id);
  },
  escapeHtml(value) {
    return String(value ?? '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;');
  },
};
