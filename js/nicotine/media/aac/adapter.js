// Select the installed decoder once. Playback stays in the viewer's Web Audio.
export const { Decoder } = await (
  nicotine.platform === 'macos' ? import('./mac.js') :
  nicotine.platform === 'linux' ? import('./fdk.js') :
  nicotine.platform === 'windows' ? import('./fdk.js') :
  Promise.reject(Error('Unsupported audio platform: ' + nicotine.platform))
);
