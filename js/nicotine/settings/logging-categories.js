import { appMetadata } from '../app-version.js';

// Each app declares its own diagnostic areas; Settings keeps no app inventory.
export function loggingCategories(metadata = appMetadata()) {
  const categories = metadata?.logging?.categories;
  if (!Array.isArray(categories)) return [];
  const seen = new Set();
  return categories.filter(item => {
    if (!item || !/^[a-z][a-z0-9-]{0,39}$/.test(item.id) ||
        typeof item.label !== 'string' || !item.label.trim() || item.label.length > 80 || seen.has(item.id)) return false;
    seen.add(item.id); return true;
  }).map(({id,label}) => ({id,label}));
}
