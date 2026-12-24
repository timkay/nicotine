// Match the existing local WebView message transport before app scripts run.
window.webkit = {messageHandlers: {windowAction: {
  postMessage(message) { Nicotine.postMessage(String(message)); }
}}};
