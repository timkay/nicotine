import { File } from '../file.js';

// Opt-in shared webview dialog presentation; apps retain their own save policy.
export function dialogDocument(html) {
  const style = File.fromModule(import.meta, './style.css').text();
  const script = File.fromModule(import.meta, './page.js').text();
  return html.replace('</head>', () => '<style>' + style + '</style></head>')
    .replace('</body>', () => '<script>' + script + '</script></body>');
}
