// A collection remains one authenticated distribution and update unit. Only
// presentation metadata and relative assets select a child from that archive.
const selectorPrefix = '--bundle-app=';
let current;

export function selectApplication(runtime) {
  const directory = runtime.directory();
  const selections = runtime.args.filter(argument => argument.startsWith(selectorPrefix));
  if (!selections.length) return {directory, selector:null};
  const owner = directory.components?.[directory.entry?.replace(/[^/]+$/, 'resource.json')];
  if (!runtime.packaged || !owner?.bundle_apps || selections.length !== 1)
    throw Error('Application selection requires an authenticated collection');
  const id = selections[0].slice(selectorPrefix.length);
  if (!/^apps\/[a-zA-Z0-9_-]+\/resource\.json$/.test(id)) throw Error('Invalid collection application');
  const app = directory.components?.[id];
  if (!app || app.bundle_apps || app.interface === 'console' ||
      app.interface === 'deferred' && !app.launcher_arguments || !app.platforms?.includes(runtime.platform))
    throw Error('Unsupported collection application');
  const folder = id.slice(0, -'resource.json'.length);
  const source = app.source || 'app.js';
  if (!/^[a-zA-Z0-9_-]+\.(m?js)$/.test(source) || !directory.files?.[folder + source])
    throw Error('Invalid collection application source');
  let icon = folder + (app.icon || 'icon.png');
  if (app.icon && (!/^[a-zA-Z0-9_.-]+$/.test(app.icon) || !directory.files[icon]))
    throw Error('Invalid collection application icon');
  if (!directory.files[icon]) icon = 'js/nicotine/assets/nicotine.png';
  return {directory:{...directory, entry:folder + source, icon}, selector:selections[0]};
}

export function applicationContext() {
  return current ??= selectApplication(nicotine);
}
export function applicationDirectory() { return applicationContext().directory; }
export function applicationArguments(args = nicotine.args) {
  const context = applicationContext();
  if (!context.selector) return args;
  if (!context.rawArguments || context.rawArguments.length !== args.length ||
      context.rawArguments.some((argument, index) => argument !== args[index])) {
    context.rawArguments = [...args];
    context.arguments = args.filter(argument => argument !== context.selector);
  }
  return context.arguments;
}
export function routedArguments(args) {
  const selector = applicationContext().selector;
  return selector ? [selector, ...args.filter(argument => argument !== selector)] : args;
}

// Updates belong to the signed distribution, including when it presents a child app.
export function applicationMetadata(directory = nicotine.directory()) {
  return nicotine.packaged ? directory.components?.[directory.entry.replace(/[^/]+$/, 'resource.json')] : directory;
}
