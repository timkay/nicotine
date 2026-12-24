import { request as httpRequest } from '../../node/http-client.js';
import { request as httpsRequest } from '../../node/https-client.js';
import { networkLoop } from '../loop.js';

export class FetchAdapter {
  constructor(url, maximum, _timeout, finish, {method = 'GET', headers = {}, body} = {}) {
    this.chunks = [];
    this.length = 0;
    this.closed = false;
    const complete = (error, result) => {
      if (this.closed) return;
      this.closed = true;
      this.chunks.length = 0;
      finish(error, result);
    };
    this.request = (url.startsWith('https:') ? httpsRequest : httpRequest)(url, {method, headers:{'Cache-Control':'no-cache', ...headers}}, response => {
      response.on('data', chunk => {
        if (this.closed) return;
        this.length += chunk.length;
        if (this.length > maximum) { complete(Error('Fetch response is too large')); return; }
        this.chunks.push(new Uint8Array(chunk));
      });
      response.on('error', error => complete(error));
      response.on('end', () => {
        if (this.closed) return;
        const bytes = new Uint8Array(this.length);
        let offset = 0;
        for (const chunk of this.chunks) { bytes.set(chunk, offset); offset += chunk.length; }
        complete(null, {status:response.statusCode, bytes:bytes.buffer});
      });
    });
    this.request.on('upgrade', () => complete(Error('Fetch cannot switch protocols')));
    this.request.on('error', error => complete(error));
    this.request.end(body);
  }
  poll() { networkLoop().poll(0); }
  cancel() { this.closed = true; this.chunks = []; this.request?.destroy(); }
}
