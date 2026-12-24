// Publisher-owned URLs are app metadata, not properties of the engine.
export function privacyPolicy(metadata) {
  const url = metadata?.privacy_policy;
  if (url === undefined || url === null || url === '') return '';
  if (typeof url !== 'string' || !/^https:\/\/[^\s/@?#]+(?:\/[^\s]*)?$/.test(url))
    throw Error('Privacy policy must be an HTTPS URL');
  return url;
}

export function httpsAddress(url) {
  const match = typeof url === 'string' && url.match(/^https:\/\/([a-zA-Z0-9.-]+)(?::([0-9]{1,5}))?(\/[^\s?#]*)$/);
  const port = match?.[2] ? Number(match[2]) : 443;
  if (!match || port < 1 || port > 65535 || match[3].split('/').some(part => part === '.' || part === '..'))
    throw Error('Expected a publisher HTTPS URL without credentials, query or fragment');
  return {host:match[1], port, path:match[3], base:url.slice(0, url.lastIndexOf('/') + 1)};
}
