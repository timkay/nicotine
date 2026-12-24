import { networking, hostPort } from '../../network/blocking.js';
import { readResponse } from './http-response.js';
import { wrapTLS } from './tls/adapter.js';
import { bytesOf } from '../../bytes.js';

function requestHeaders(lines) {
  const headers = new Map();
  for (const line of lines) {
    if (/[\r\n\0]/.test(line)) throw Error('Invalid HTTP header');
    const match = /^([!#$%&'*+.^_`|~\dA-Za-z-]+):[ \t]*([^\r\n\0]*)$/.exec(line);
    if (!match || /[\x00-\x08\x0b-\x1f\x7f]/.test(match[2])) throw Error('Invalid HTTP header');
    const name = match[1].toLowerCase();
    if (['content-length', 'transfer-encoding', 'connection'].includes(name))
      throw Error('HTTP framing header is managed automatically: ' + name);
    if (headers.has(name)) headers.set(name, headers.get(name) + ', ' + match[2]);
    else headers.set(name, match[2]);
  }
  return headers;
}

export function parseURL(url) {
  const match = url.match(/^(https?):\/\/([^/?#]+)([^#]*)$/i);
  if (!match) throw Error('Only explicit http:// or https:// URLs are supported');
  const scheme = match[1].toLowerCase(), target = hostPort(match[2], scheme === 'https' ? 443 : 80);
  const path = match[3] || '/';
  if (/[\r\n\0 ]/.test(url) || match[2].includes('@') || /[^\x21-\x7e]/.test(target.host)) throw Error('Invalid URL; use an ASCII or punycode hostname');
  return { ...target, scheme, authority: match[2], path: path.startsWith('?') ? '/' + path : path };
}
export function fetchBytes(url, options = {}) {
  if (/[\r\n]/.test(options.accept || '')) throw Error('Invalid HTTP Accept header');
  let method = options.method ?? 'GET';
  if (typeof method !== 'string' || !method.length || /[^!#$%&'*+.^_`|~\dA-Za-z-]/.test(method))
    throw Error('Invalid HTTP method');
  let body = options.body === undefined ? undefined :
    typeof options.body === 'string' ? bytesOf(options.body) : options.body;
  const headers = requestHeaders(options.headers || []);
  const original = parseURL(url),
    network = networking();
  let target = original,
    result;
  try {
    for (let redirects = 0; redirects <= 5; redirects++) {
      let socket = network.connect(target.host, target.port);
      try {
        if (target.scheme === 'https') socket = wrapTLS(socket, target.host, {caFile: options.caFile});
        const fields = new Map([['host', target.authority], ['accept', options.accept || '*/*'],
          ['user-agent', 'Nicotine'], ['accept-encoding', 'identity'], ...headers]);
        fields.set('connection', 'close');
        if (body !== undefined) {
          fields.set('content-length', String(body.length));
          if (!fields.has('content-type')) fields.set('content-type', 'application/x-www-form-urlencoded');
        }
        socket.write(method + ' ' + target.path + ' HTTP/1.1\r\n' +
          [...fields].map(([name, value]) => name + ': ' + value + '\r\n').join('') + '\r\n');
        if (body?.length) socket.write(body);
        result = readResponse(socket, {head: method === 'HEAD'});
      } finally {
        socket.close();
      }
      if ([301, 302, 303, 307, 308].includes(result.status)) {
        const location = result.headers.location;
        if (!location) throw Error('Redirect has no location');
        if (/^[a-z][a-z0-9+.-]*:/i.test(location) && !/^https?:/i.test(location))
          throw Error('Redirect protocol is unsupported');
        const next = parseURL(
          /^https?:/i.test(location)
            ? location
            : location.startsWith('//')
              ? target.scheme + ':' + location
              : target.scheme + '://' +
                target.authority +
                (location.startsWith('/')
                  ? location
                  : target.path.replace(/[^/]*$/, '') + location),
        );
        if (target.scheme === 'https' && next.scheme !== 'https') throw Error('Refusing HTTPS redirect to unencrypted HTTP');
        if (target.scheme !== next.scheme || target.host !== next.host || target.port !== next.port)
          for (const name of ['authorization', 'proxy-authorization', 'cookie', 'host']) headers.delete(name);
        if ((result.status === 303 && method !== 'HEAD') ||
            ([301, 302].includes(result.status) && method === 'POST')) {
          method = 'GET'; body = undefined;
          headers.delete('content-type');
        }
        target = next;
        if (redirects === 5) throw Error('Too many redirects');
        continue;
      }
      if (result.status < 200 || result.status >= 300) throw Error('HTTP ' + result.status);
      break;
    }
  } finally {
    network.close();
  }
  options.onResponse?.({url: target.scheme + '://' + target.authority + target.path,
    status: result.status, headers: result.headers});
  return result.body;
}
