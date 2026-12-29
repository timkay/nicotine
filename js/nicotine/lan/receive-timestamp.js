export const { ReceiveTimestamp } = await (
  nicotine.platform === 'linux' ? import('./receive-timestamp-linux.js') :
  import('./receive-timestamp-unavailable.js')
);
