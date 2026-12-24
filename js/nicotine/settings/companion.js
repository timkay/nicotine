import { settingsRequest, runSettingsCompanion } from './dispatch.js';
const request = settingsRequest();
if (!request) throw Error('Missing Settings companion section');
await runSettingsCompanion(request);
