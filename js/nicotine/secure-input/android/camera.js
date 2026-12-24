import {Java} from '../../../jni/java.js';
import {Worker} from '../../android/worker.js';

const type = name => Java.type(name);
const activity = type('android/app/Activity');
const view = type('android/view/View');
const cameraType = type('android/hardware/Camera');

// Camera preview stays in a native SurfaceView. The app's WebView draws the
// controls above it, and ZXing decodes frames on a separate JS worker.
export class CameraScanner {
  constructor(adapter, done) {
    this.adapter = adapter; this.host = Java.host; this.done = done;
    this.active = true; this.generation = 0; this.requested = false; this.lostFocus = false;
    this.surface = type('android/view/SurfaceView').constructor('(Landroid/content/Context;)V')(this.host);
    this.holder = type('android/view/SurfaceView').method('getHolder', '()Landroid/view/SurfaceHolder;')(this.surface);
    this.surfaceCallback = Java.proxy(['android/view/SurfaceHolder$Callback'], (method, holder) => {
      try {
        if (method === 'surfaceCreated') this.startCamera();
        else if (method === 'surfaceDestroyed') this.stopCamera();
      } finally { if (holder) Java.release(holder); }
    });
    type('android/view/SurfaceHolder').method('addCallback', '(Landroid/view/SurfaceHolder$Callback;)V')(this.holder, this.surfaceCallback.object);
    const params = type('android/widget/FrameLayout$LayoutParams').constructor('(II)V')(-1, -1);
    try { type('android/view/ViewGroup').method('addView', '(Landroid/view/View;ILandroid/view/ViewGroup$LayoutParams;)V')(adapter.root, this.surface, 0, params); }
    finally { Java.release(params); }
    this.background = view.method('getBackground', '()Landroid/graphics/drawable/Drawable;')(adapter.webview);
    type('android/webkit/WebView').method('setBackgroundColor', '(I)V')(adapter.webview, 0);
    adapter.events.scannerStarted();
    this.focusObserver = view.method('getViewTreeObserver', '()Landroid/view/ViewTreeObserver;')(adapter.root);
    this.focusListener = Java.proxy(['android/view/ViewTreeObserver$OnWindowFocusChangeListener'], (_method, focused) => {
      if (!this.requested) return;
      if (!focused) this.lostFocus = true;
      else if (this.lostFocus && !this.permitted()) this.fail('Camera permission is needed to scan a QR code.');
    });
    type('android/view/ViewTreeObserver').method('addOnWindowFocusChangeListener', '(Landroid/view/ViewTreeObserver$OnWindowFocusChangeListener;)V')(this.focusObserver, this.focusListener.object);
    if (!this.permitted()) {
      this.requested = true;
      const permissions = Java.array('[Ljava/lang/String;', ['android.permission.CAMERA']);
      try { activity.method('requestPermissions', '([Ljava/lang/String;I)V')(this.host, permissions, 19023); }
      finally { Java.release(permissions); }
    }
  }
  permitted() { return activity.method('checkSelfPermission', '(Ljava/lang/String;)I')(this.host, 'android.permission.CAMERA') === 0; }
  startCamera() {
    if (!this.active || this.camera || !this.adapter.active || !this.permitted()) return;
    const surface = type('android/view/SurfaceHolder').method('getSurface', '()Landroid/view/Surface;')(this.holder);
    try { if (!surface || !type('android/view/Surface').method('isValid', '()Z')(surface)) return; }
    finally { if (surface) Java.release(surface); }
    let parameters, modes;
    try {
      this.camera = cameraType.staticMethod('open', '()Landroid/hardware/Camera;')();
      cameraType.method('setPreviewDisplay', '(Landroid/view/SurfaceHolder;)V')(this.camera, this.holder);
      cameraType.method('setDisplayOrientation', '(I)V')(this.camera, 90);
      parameters = cameraType.method('getParameters', '()Landroid/hardware/Camera$Parameters;')(this.camera);
      const parameterType = type('android/hardware/Camera$Parameters');
      modes = parameterType.method('getSupportedFocusModes', '()Ljava/util/List;')(parameters);
      if (modes && type('java/util/List').method('contains', '(Ljava/lang/Object;)Z')(modes, 'continuous-picture'))
        parameterType.method('setFocusMode', '(Ljava/lang/String;)V')(parameters, 'continuous-picture');
      cameraType.method('setParameters', '(Landroid/hardware/Camera$Parameters;)V')(this.camera, parameters);
      cameraType.method('startPreview', '()V')(this.camera);
      this.preview = Java.proxy(['android/hardware/Camera$PreviewCallback'], (_method, data, camera) => {
        try { if (this.active && data && !this.worker) this.decode(data, camera); }
        catch (error) { console.error(error.stack || error); this.fail('Could not scan a QR code.'); }
        finally { if (data) Java.release(data); if (camera) Java.release(camera); }
      });
      this.nextFrame();
    } catch (error) { console.error(error.stack || error); this.fail('Could not open the camera.'); }
    finally { if (modes) Java.release(modes); if (parameters) Java.release(parameters); }
  }
  nextFrame() {
    if (this.active && this.camera && !this.worker)
      cameraType.method('setOneShotPreviewCallback', '(Landroid/hardware/Camera$PreviewCallback;)V')(this.camera, this.preview.object);
  }
  decode(data, camera) {
    const parameters = cameraType.method('getParameters', '()Landroid/hardware/Camera$Parameters;')(camera);
    const size = type('android/hardware/Camera$Parameters').method('getPreviewSize', '()Landroid/hardware/Camera$Size;')(parameters);
    try {
      const sizeType = type('android/hardware/Camera$Size');
      const width = sizeType.field('width', 'I')(size), height = sizeType.field('height', 'I')(size);
      this.workerGeneration = this.generation;
      this.worker = new Worker('js/nicotine/secure-input/android/qr-camera.js', {width, height}, [data]);
    } finally { Java.release(size); Java.release(parameters); }
  }
  poll() {
    if (!this.active) return;
    if (this.worker) {
      try {
        const value = this.worker.poll();
        if (value !== undefined) {
          this.worker = null;
          if (this.workerGeneration === this.generation) {
            if (value && this.adapter.options.acceptQR(value)) { this.finish(value); return; }
            if (value) this.adapter.events.scannerError();
          }
          this.nextFrame();
        }
      } catch (error) { console.error(error.stack || error); this.worker = null; this.fail('Could not scan a QR code.'); return; }
    }
    if (!this.camera && this.permitted()) this.startCamera();
  }
  torch() {
    if (!this.camera) return;
    const parameters = cameraType.method('getParameters', '()Landroid/hardware/Camera$Parameters;')(this.camera);
    let modes;
    try {
      const parameterType = type('android/hardware/Camera$Parameters');
      modes = parameterType.method('getSupportedFlashModes', '()Ljava/util/List;')(parameters);
      if (!modes || !type('java/util/List').method('contains', '(Ljava/lang/Object;)Z')(modes, 'torch')) {
        this.adapter.events.torchChanged(null); return;
      }
      this.torchOn = !this.torchOn;
      parameterType.method('setFlashMode', '(Ljava/lang/String;)V')(parameters, this.torchOn ? 'torch' : 'off');
      cameraType.method('setParameters', '(Landroid/hardware/Camera$Parameters;)V')(this.camera, parameters);
      this.adapter.events.torchChanged(this.torchOn);
    } finally { if (modes) Java.release(modes); Java.release(parameters); }
  }
  stopCamera() {
    this.generation++;
    if (!this.camera) return;
    cameraType.method('setOneShotPreviewCallback', '(Landroid/hardware/Camera$PreviewCallback;)V')(this.camera, null);
    cameraType.method('stopPreview', '()V')(this.camera);
    cameraType.method('release', '()V')(this.camera);
    Java.release(this.camera); this.camera = null;
    if (this.preview) { this.preview.close(); this.preview = null; }
  }
  fail(message) { this.finish('error:' + message); }
  finish(value) { if (!this.active) return; this.close(!value || value.startsWith('error:')); if (value) this.done(value); }
  close(reopenChoice = true) {
    if (!this.active) return;
    this.active = false;
    this.stopCamera();
    if (this.worker) { this.worker.cancel(); this.adapter.retiredScannerWorkers.push(this.worker); this.worker = null; }
    type('android/view/ViewTreeObserver').method('removeOnWindowFocusChangeListener', '(Landroid/view/ViewTreeObserver$OnWindowFocusChangeListener;)V')(this.focusObserver, this.focusListener.object);
    this.focusListener.close(); Java.release(this.focusObserver);
    type('android/view/SurfaceHolder').method('removeCallback', '(Landroid/view/SurfaceHolder$Callback;)V')(this.holder, this.surfaceCallback.object);
    this.surfaceCallback.close(); Java.release(this.holder);
    type('android/view/ViewGroup').method('removeView', '(Landroid/view/View;)V')(this.adapter.root, this.surface);
    Java.release(this.surface);
    view.method('setBackground', '(Landroid/graphics/drawable/Drawable;)V')(this.adapter.webview, this.background);
    if (this.background) Java.release(this.background);
    this.adapter.events.scannerFinished(reopenChoice);
  }
}
