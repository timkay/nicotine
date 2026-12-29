import { AsyncFetch } from '../../../network/async-fetch.js';
import { utf8 } from '../../text.js';
import { runtimeVersion } from '../../runtime-version.js';
import { updateCatalog } from '../policy.js';
import { selectUpdate } from '../selection.js';
import { fullApp } from '../full-app.js';

// The window polls either a store task or a bounded manifest fetch.
export class UpdateCheck {
  constructor(store, channel) {
    this.store = store;
    this.channel = channel;
    this.started = Date.now();
    this.sequence = store.beginAvailability();
    this.done = false;
    if (channel?.channel === 'google-play') {
      this.request = channel.startCheck();
    } else {
      this.source = updateCatalog(store.metadata);
      this.request = new AsyncFetch(this.source);
    }
  }
  poll() {
    if (this.done) return;
    try {
      if (this.channel?.channel === 'google-play') {
        const offer = this.request.poll();
        if (offer === undefined) return;
        this.playOffer = offer;
        this.finish(null);
        return;
      }
      this.request.poll();
      if (!this.request.done) return;
      if (this.request.error) throw this.request.error;
      if (this.request.result.status === 404) {
        // An unpublished app manifest means there is no update to offer.
        this.store.publishAvailability(null, null, this.started, this.sequence);
        this.finish(null);
        return;
      }
      if (this.request.result.status !== 200) throw Error('Update server did not return HTTP 200');
      const catalog = utf8(this.request.result.bytes);
      const {full, release} = selectUpdate(catalog, this.store.metadata, {
        platform:nicotine.platform, runtimeVersion, source:this.source, fullApp, channel:this.channel,
      });
      this.store.publishAvailability(full, release, this.started, this.sequence);
      this.finish(null);
    } catch (error) { this.finish(error); }
  }
  finish(error, detail = {}) {
    if (this.done) return;
    this.done = true;
    if (error || this.channel?.channel === 'google-play') this.request.cancel();
    try {
      this.store.publishCheckResult({finished:Date.now(), error:error?.message || null, ...detail}, this.sequence);
    } catch (resultError) { this.resultError = resultError; }
  }
  cancel() {
    if (this.done) return;
    this.done = true;
    this.request.cancel();
  }
}
