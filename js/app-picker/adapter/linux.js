import { GtkWebViewAdapter } from '../../nicotine/webview-gtk.js';
import { launch } from '../../nicotine/process-linux.js';
export class Adapter extends GtkWebViewAdapter { launch(arguments_) { launch(arguments_); } }
