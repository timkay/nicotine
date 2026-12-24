import { decodeStrictUTF8 } from '../utf8.js';
import { parseArguments } from './arguments.js';

// Shared command-line policy. No option is interpreted by the native engine.
const usage = `Usage: nicotine [--] app.js|app.nic|app.run [app arguments]
       nicotine [--bg|--fg] app.js|app.nic|app.run [app arguments]
       nicotine --version
       nicotine --help
       nicotine --licenses
       nicotine --list-modules [--platform=linux|macos|windows|android|ios] app.js

Starts one app. Arguments after its filename belong to that app.
Launcher is the separate application that displays the available apps.`;

function fail(message) {
  nicotine.startup('console');
  // Ordinary OS output/exit calls, through the same bridge available to apps.
  const windows = nicotine.platform === 'windows';
  const libc = Native.library(windows ? 'msvcrt.dll' :
    nicotine.platform === 'macos' ? '/usr/lib/libSystem.B.dylib' : 'libc.so.6');
  const line = `nicotine: ${message}\n`;
  const bytes = encodeURIComponent(line).replace(/%[0-9A-F]{2}|./g, 'x').length;
  if (windows) libc._write(2, line, bytes);
  else libc.i64.write(2, line, BigInt(bytes));
  libc.void.exit(2);
}

function print(value) {
  nicotine.startup('console');
  console.log(value);
}

function main(args, installation) {
  // Options after the filename belong to the selected app, including mode
  // overrides. Leading --bg/--fg options are forwarded to that same app-side parser.
  const prefix = parseArguments(args, {bg: true, fg: true}, {stopAtOperand: true, unknown: true});
  if (prefix.events.length) {
    args = prefix.remaining;
    if (!prefix.operands.length) return fail('Background/foreground options require an application filename');
  }
  if (!args.length || args[0] === '--help') {
    print(usage + (installation ?
      "\n\n       installer.run --install       Install for the current user\n       installer.run --installer     Open the installer window" : ""));
    return;
  }
  if (args[0] === '--version') {
    if (args.length !== 1) return fail('--version takes no arguments');
    print(`nicotine v${nicotine.runtimeVersion || nicotine.abi} / ABI ${nicotine.abi} / QuickJS ${nicotine.engineVersion} / ${nicotine.platform}`);
    return;
  }
  if (args[0] === '--licenses') {
    if (args.length !== 1) return fail('--licenses takes no arguments');
    for (const name of nicotine.runtimeFiles.filter(name => name.startsWith('licenses/'))) {
      print(`--- ${name} ---\n${decodeStrictUTF8(nicotine.runtimeFile(name))}`);
    }
    return;
  }
  if (args[0] === '--list-modules') {
    const remaining = args.slice(1);
    const platform = remaining[0]?.startsWith('--platform=')
      ? remaining.shift().slice('--platform='.length) : nicotine.platform;
    if (!['linux', 'macos', 'windows', 'android', 'ios'].includes(platform)) return fail(`Unknown platform: ${platform}`);
    if (remaining[0] === '--') remaining.shift();
    if (remaining.length !== 1) return fail('--list-modules requires one filename');
    for (const name of nicotine.modules(remaining[0], platform)) print(name);
    return;
  }
  const remaining = args[0] === '--' ? args.slice(1) : args;
  if (!remaining.length) return fail('Missing application filename');
  if (args[0] !== '--' && remaining[0].startsWith('-')) return fail(`Unknown option: ${remaining[0]}`);
  nicotine.run(remaining[0], [...prefix.events.map(event => '--' + event.option.name), ...remaining.slice(1)]);
}

export function launch(args, {installation = false} = {}) {
  try { main(args, installation); }
  catch (error) { fail(error.message); }
}
