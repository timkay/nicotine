import { menuLabels } from './menu-model.js';
import { QtUpdateMenu } from './updates/qt/menu.js';
import { MissingPackageError } from './error-window.js';
import { QtAdapter } from './adapter-qt.js';
import { windowCapabilities } from './window.js';
import { WindowGeometry } from './window-geometry.js';
import { x11WorkArea } from './work-area-x11.js';
import { Adapter as LinuxProcess } from './reload/linux.js';
import { encodeText } from './encode-text.js';

export class QtWebViewAdapter extends QtAdapter {
  viewSource(app, preferences) { return qtWindowSource(app, preferences); }

  findProgram(app) {
    const override = app.environment('NICOTINE_QML');
    const glib = Native.library('libglib-2.0.so.0');
    const candidates = override ? [override] : [
      '/usr/lib/qt6/bin/qml', '/usr/lib64/qt6/bin/qml', 'qml6', 'qml-qt6', 'qml',
    ];
    for (const name of candidates) {
      const path = glib.ptr.g_find_program_in_path(name);
      if (Native.isNull(path)) continue;
      try { return app.libc.str.strncpy(new ArrayBuffer(4096), path, 4095n); }
      finally { glib.void.g_free(path); }
    }
    return null;
  }

  // A session adapter can use the installed QML host without owning the main
  // event loop. Only this child receives the optional platform override.
  spawnView(app, program, path, {platform, quiet = false} = {}) {
    const glib = Native.library('libglib-2.0.so.0');
    const buffers = [program, path].map(value => encodeText(value + '\0'));
    const argv = new BigUint64Array([...buffers.map(value => Native.address(value)), 0n]);
    const pid = new Int32Array(1);
    let environment = glib.ptr.g_get_environ();
    try {
      if (platform) environment = glib.ptr.g_environ_setenv(environment, 'QT_QPA_PLATFORM', platform, 1);
      // Reap explicitly; optional probes discard diagnostics and inherit no stdin.
      const flags = 2 | (quiet ? 8 | 16 : 0);
      if (!glib.g_spawn_async(null, argv.buffer, environment, flags, undefined, null, pid.buffer, null))
        throw Error('Cannot start installed Qt WebEngine');
      return pid[0];
    } finally { glib.void.g_strfreev(environment); }
  }

  runWebView(app) {
    // Qt's installed QML host supplies Chromium/WebRTC. Both the QML source and
    // injected page script below ship as readable source in this app package.
    const glib = Native.library('libglib-2.0.so.0');
    const program = this.findProgram(app);
    if (!program) {
      throw new MissingPackageError('Qt 6 QML', ['qml-qt6', 'qml6-module-qtwebengine'],
        `Missing program: ${app.environment('NICOTINE_QML') || 'Qt 6 QML host'}`);
    }
    const preferences = `${app.directory}/${app.engineTest ? 'engine-test' : 'qt'}.ini`;
    let cascadeArea = null;
    if (app.environment('DISPLAY') && !app.environment('QT_QPA_PLATFORM').startsWith('wayland')) {
      cascadeArea = x11WorkArea();
    }
    // Use a per-process QML directory: simultaneous launches must not overwrite
    // one another's profile identity or launch coordinates before Qt reads them.
    app.qmlDirectory = `${app.directory}/qml-${app.libc.getpid()}`;
    app.mkdir(app.qmlDirectory);
    const files = [];
    const writeComponent = (name, text) => {
      const path = app.qmlDirectory + '/' + name;
      files.push(path);
      app.writeText(path, text);
      return path;
    };
    app.placementPath = `${app.qmlDirectory}/placement.ini`;
    app.activationPath = `${app.qmlDirectory}/activation.ini`;
    app.reloadRequestPath = `${app.directory}/reload-${app.libc.getpid()}.ini`;
    app.raise = () => app.writeText(app.activationPath, `[General]\ntoken=${Date.now()}\n`);
    app.cascadeArea = cascadeArea;
    const windows = new Map();
    let updates, pid;
    const status = new Int32Array(1);
    let childFinished = false;
    const process = new LinuxProcess();
    const wait = flags => {
      const result = process.waitChild(pid, status, flags);
      childFinished = result !== 0;
      return result;
    };
    try {
      updates = new QtUpdateMenu(app, app.qmlDirectory);
      app.writeText(app.reloadRequestPath, '[General]\nrestart=false\n');
      // Let Qt flush the browser profile on normal close or in-place restart.
      app.closeForReload = () => app.writeText(app.reloadRequestPath, '[General]\nrestart=true\n');
      app.updateMenuPaths = {state: updates.statePath, request: updates.requestPath};
      app.quit = app.closeForReload;
      const qml = this.viewSource(app, preferences, writeComponent);
      const path = writeComponent(app.engineTest ? 'engine-test.qml' : 'viewer.qml', qml);
      pid = this.spawnView(app, program, path);
      this.monitorView(app, preferences, updates, windows, pid, wait);
      app.check(status[0] === 0, 'Qt WebEngine exited with an error; check its diagnostics and required packages.');
    } finally {
      if (pid) {
        // A parent-side failure can leave Qt running. waitpid verifies that
        // this is still our child before sending a signal to its PID.
        if (!childFinished && wait(1) === 0) {
          app.libc.kill(pid, 15);
          const deadline = performance.now() + 2000;
          while (wait(1) === 0 && performance.now() < deadline) app.libc.usleep(20000);
          if (!childFinished) { app.libc.kill(pid, 9); wait(0); }
        }
        glib.void.g_spawn_close_pid(pid);
      }
      for (const geometry of windows.values()) geometry.close();
      for (const file of [...files, app.reloadRequestPath, app.placementPath, app.activationPath]) app.libc.unlink(file);
      updates?.close();
      app.libc.rmdir(app.qmlDirectory);
    }
  }

  monitorView(app, preferences, updates, windows, pid, wait) {
    let previousStartup = app.login.enabled();
    const windowGeometry = token => {
      if (!windows.has(token)) windows.set(token, new WindowGeometry(app.id, pid));
      return windows.get(token);
    };
    for (;;) {
      const result = wait(1); // WNOHANG
      app.check(result >= 0, 'Cannot wait for Qt WebEngine');
      if (!app.engineTest) {
        const match = app.readText(preferences).match(/^startup=(true|false)$/m);
        if (match && (match[1] === 'true') !== previousStartup) {
          previousStartup = match[1] === 'true';
          app.login.set(previousStartup);
        }
      }
      if (!app.engineTest) {
        const windowState = app.readText(app.placementPath);
        for (const match of windowState.matchAll(/^frame_([0-9.]+)=([^\r\n]+)$/gm)) {
          const fields = match[2].split('|');
          const closed = fields[0] === 'closed';
          if (closed) fields.shift();
          // A closed marker persists while sibling windows remain open.
          const geometry = windows.get(match[1]) || (!closed && result !== pid && windowGeometry(match[1]));
          if (!geometry) continue;
          const frame = fields.map(Number);
          if (frame.length === 4 && frame.every(Number.isFinite)) geometry.observe(frame);
          if (closed) {
            geometry.close();
            windows.delete(match[1]);
          }
        }
        const request = windowState.match(/^request=([^\r\n]+)$/m);
        // QSettings stores a simple pipe-separated numeric request. Each window
        // asks only once, after its saved geometry and actual Qt backend exist.
        if (result !== pid && request && request[1] !== app.lastPlacementRequest) {
          const values = request[1].split('|').map(Number);
          if (values.length === 9 && values.every(Number.isFinite)) {
            app.lastPlacementRequest = request[1];
            const frame = windowGeometry(String(values[0])).place(values.slice(1, 5), values.slice(5), app.cascade);
            const frames = [...windowState.matchAll(/^frame_[^\r\n]+/gm)].map(match => match[0]).join('\n');
            app.writeText(app.placementPath, `[General]\nrequest=${request[1]}\nresponse=${[values[0], ...frame].join('|')}\n${frames}\n`);
          }
        }
      }
      if (result === pid) break;
      app.pollReload();
      updates.poll();
      app.libc.usleep(100000);
    }
  }
}

// Shared single-window view; a session host may supply profile and lifecycle.
export function qtWindowSource(app, preferences, session = false) {
  const place = !app.engineTest && (app.cascade || !session);
  return `
import QtQuick
import QtQuick.Controls
import QtQuick.Window
import QtWebEngine
import Qt.labs.settings
ApplicationWindow {
    id: root
    component ToggleMenuItem: MenuItem {
        id: toggle
        checkable: true
        indicator: Rectangle {
            implicitWidth: 14; implicitHeight: 14
            x: toggle.leftPadding; y: (toggle.height - height) / 2
            color: "transparent"; border.color: toggle.palette.text; radius: 2
            opacity: toggle.enabled ? 1 : 0.4
            Text { anchors.centerIn: parent; text: toggle.checked ? "✓" : ""; color: toggle.palette.text }
        }
    }
    property var sessionManager: null
    ${app.activationPath ? `Settings { id: activationRequest; fileName: ${JSON.stringify(app.activationPath)} }
    property string lastActivation: ""
    Timer { interval: 200; repeat: true; running: true; onTriggered: {
        activationRequest.sync();
        var token = String(activationRequest.value('token', ''));
        if (!token || token === root.lastActivation) return;
        root.lastActivation = token;
        if (root.visibility === Window.Minimized) root.showNormal();
        root.recoverVisibility();
        root.raise(); root.requestActivate();
    } }` : ''}

    Dialog {
        id: aboutDialog
        title: ${JSON.stringify('About ' + app.title)}
        width: Math.min(root.width - 32, 380)
        anchors.centerIn: parent
        modal: true
        standardButtons: Dialog.Ok
        contentItem: Column {
            spacing: 6
            Label { width: parent.width; text: ${JSON.stringify(app.aboutText)}; wrapMode: Text.Wrap }
            Button { text: "Privacy Policy"; visible: ${!!app.privacyPolicyURL}; onClicked: Qt.openUrlExternally(${JSON.stringify(app.privacyPolicyURL)}) }
        }
    }
    property string windowKey: ""
    property var cameraInfo: null
    property bool pickerWindow: false
    ${app.reloadMonitor || app.updateMenuPaths ? `Settings {
        id: reloadRequest
        fileName: ${JSON.stringify(app.reloadRequestPath)}
    }
    Timer { interval: 250; repeat: true; running: true; onTriggered: {
        reloadRequest.sync();
        // Settings properties do not receive notifications from another process.
        if (String(reloadRequest.value('restart', false)) !== 'true') return;
        stop();
        if (root.sessionManager) {
            for (var key in root.sessionManager.views) root.sessionManager.views[key].saveFrame();
            root.sessionManager.model.quit();
        } else { root.saveFrame(); root.close(); }
    } }` : ''}
    visible: !${Boolean(place)}
    title: ${JSON.stringify(app.windowTitle ?? app.title)}
    width: prefs.windowWidth; height: prefs.windowHeight
    x: prefs.windowX; y: prefs.windowY
    minimumWidth: pickerWindow ? 320 : 432; minimumHeight: pickerWindow ? 240 : 243
    flags: Qt.Window | Qt.FramelessWindowHint | (prefs.top ? Qt.WindowStaysOnTopHint : 0)
    ToolBar {
        anchors.left: parent.left; anchors.right: parent.right; anchors.top: parent.top
        z: 4
        visible: root.pickerWindow
        height: visible ? 36 : 0
        MouseArea {
            anchors.fill: parent
            onPressed: root.startSystemMove()
            onDoubleClicked: root.visibility === Window.Maximized ? root.showNormal() : root.showMaximized()
        }
        ToolButton {
            id: titlebarMenu
            x: 0; width: 36; height: 36; text: "☰"
            Accessible.name: "Application menu"
            onClicked: appMenu.popup(titlebarMenu, 0, titlebarMenu.height)
        }
        Label {
            x: 44; width: Math.max(0, parent.width - 160); height: 36
            text: root.title; elide: Text.ElideRight; verticalAlignment: Text.AlignVCenter
        }
        ToolButton { x: parent.width - 108; width: 36; height: 36; text: "−"; Accessible.name: "Minimize"; onClicked: root.showMinimized() }
        ToolButton { x: parent.width - 72; width: 36; height: 36; text: root.visibility === Window.Maximized ? "❐" : "□"; Accessible.name: "Maximize or restore"; onClicked: root.visibility === Window.Maximized ? root.showNormal() : root.showMaximized() }
        ToolButton { x: parent.width - 36; width: 36; height: 36; text: "×"; Accessible.name: "Close"; onClicked: root.close() }
    }
    Shortcut { sequence: "F10"; enabled: root.pickerWindow; onActivated: appMenu.popup(titlebarMenu, 0, titlebarMenu.height) }
    property bool compact: true
    property real aspectRatio: ${app.aspectRatio || 0}
    property bool contentVisible: ${app.uiTest}
    property bool placed: false
    property bool placementRequested: false
    function recoverVisibility() {
        if (!root.windowCapabilities.restorePosition) return;
        var screens = Qt.application.screens;
        for (var i = 0; i < screens.length; i++) {
            var screen = screens[i];
            if (root.x < screen.virtualX + screen.width && root.x + root.width > screen.virtualX &&
                root.y < screen.virtualY + screen.height && root.y + root.height > screen.virtualY) return;
        }
        if (screens.length) { root.x = screens[0].virtualX; root.y = screens[0].virtualY; }
    }
    property real placementToken: Date.now() + Math.random()
    Settings { id: placement; fileName: ${JSON.stringify(app.placementPath)} }
    ${place ? `Timer { interval: 100; running: true; repeat: true; onTriggered: {
        if (!root.windowCapabilities.restorePosition) { root.visible = true; stop(); return; }
        if (!root.placementRequested) {
            placement.sync();
            // Only one outstanding request; its owner acknowledges the reply
            // before another window can replace it.
            if (String(placement.value('request', '')) !== '') return;
            // Session windows restore their frame after Component completion.
            var area = ${JSON.stringify(app.cascadeArea)};
            if (!area) { root.visible = true; stop(); return; }
            // Intersect the desktop work area with this window's monitor.
            var left = Math.max(area[0], root.screen.virtualX);
            var top = Math.max(area[1], root.screen.virtualY);
            var right = Math.min(area[0] + area[2], root.screen.virtualX + root.screen.width);
            var bottom = Math.min(area[1] + area[3], root.screen.virtualY + root.screen.height);
            if (right <= left || bottom <= top) { root.visible = true; stop(); return; }
            placement.setValue('response', '');
            placement.setValue('request', [root.placementToken, root.x, root.y, root.width, root.height, left, top, right-left, bottom-top].join('|'));
            placement.sync(); root.placementRequested = true;
        }
        placement.sync();
        var result = String(placement.value('response', '')).split('|').map(Number);
        if (result.length === 5 && result[0] === root.placementToken) {
            root.x = result[1]; root.y = result[2]; root.width = result[3]; root.height = result[4];
            placement.setValue('request', ''); placement.setValue('response', ''); placement.sync();
            root.visible = true; stop();
        }
    } }` : ''}
    property bool fittingVideo: false
    // Wayland owns top-level positioning and interactive resize geometry.
    // Its compositor must receive the gesture while the pointer press is live.
    readonly property bool compositorGestures: Qt.platform.pluginName.indexOf('wayland') === 0
    readonly property var windowCapabilities: (${windowCapabilities.toString()})(Qt.platform.pluginName)
    property var resizeStart: null
    property real lastWidth: 0
    property real lastHeight: 0
    property var fitFrame: ${app.fitVideoFrame.toString()}
    function constrainVideo() {
        if (pickerWindow || !placed || fittingVideo || resizeStart || !compact || visibility !== Window.Windowed) return;
        fittingVideo = true;
        var frame = fitFrame(width, height, lastWidth, lastHeight, 0, 0, root.aspectRatio);
        width = Math.max(432, frame[0]); height = root.aspectRatio ? Math.round(width / root.aspectRatio) : frame[1];
        lastWidth = width; lastHeight = height;
        fittingVideo = false;
    }
    function beginResize(edges, point) {
        if (visibility !== Window.Windowed) return;
        if (compositorGestures) {
            root.startSystemResize(edges);
            return;
        }
        resizeStart = {edges: edges, pointerX: point.x, pointerY: point.y,
                       x: x, y: y, width: width, height: height};
    }
    function resizeVideo(point) {
        var start = resizeStart;
        if (!start) return;
        var dx = point.x - start.pointerX, dy = point.y - start.pointerY;
        var horizontal = start.edges & (Qt.LeftEdge | Qt.RightEdge);
        var vertical = start.edges & (Qt.TopEdge | Qt.BottomEdge);
        var width = start.width + (horizontal ? (start.edges & Qt.LeftEdge ? -dx : dx) : 0);
        var height = start.height + (vertical ? (start.edges & Qt.TopEdge ? -dy : dy) : 0);
        var frame = fitFrame(width, height, start.width, start.height, 0, 0, root.aspectRatio);
        width = Math.max(432, frame[0]); height = root.aspectRatio ? Math.round(width / root.aspectRatio) : frame[1];
        root.width = width; root.height = height;
        if (start.edges & Qt.LeftEdge) root.x = start.x + start.width - width;
        if (start.edges & Qt.TopEdge) root.y = start.y + start.height - height;
        lastWidth = width; lastHeight = height;
    }
    function finishResize() { resizeStart = null; saveFrame(); }
    onWidthChanged: aspectCorrection.restart()
    onHeightChanged: aspectCorrection.restart()
    Timer { id: aspectCorrection; interval: 0; onTriggered: root.constrainVideo() }
    property string focusFunction: ${JSON.stringify(`(${app.focusPage.toString()})`)}
    Settings {
        id: prefs
        fileName: ${JSON.stringify(preferences)}
        category: windowKey
        property int windowX: ${app.state.x ?? 120}
        property int windowY: ${app.state.y ?? 120}
        property int windowWidth: ${app.state.width}
        property int windowHeight: ${app.state.height}
        property bool top: ${app.state.top}
        property bool fullscreen: ${app.state.fullscreen}
        property bool startup: ${app.login.enabled()}
    }
    function setFullScreen(value) {
        if (value) saveFrame();
        prefs.fullscreen = value; prefs.sync();
        if (value) root.showFullScreen();
        else { root.showNormal(); root.width = prefs.windowWidth; root.height = prefs.windowHeight; root.x = prefs.windowX; root.y = prefs.windowY; }
    }
    function saveFrame() {
        if (!placed) return;
        if (root.visibility === Window.Minimized || root.visibility === Window.Maximized || root.visibility === Window.FullScreen) { publishFrame(); return; }
        prefs.windowX = root.x; prefs.windowY = root.y;
        prefs.windowWidth = root.width; prefs.windowHeight = root.height;
        prefs.sync();
        publishFrame();
    }
    function publishFrame() {
        placement.setValue('frame_' + root.placementToken, [prefs.windowX, prefs.windowY, prefs.windowWidth, prefs.windowHeight].join('|'));
        placement.sync();
        if (sessionManager) sessionManager.model.frame(windowKey, {x: prefs.windowX, y: prefs.windowY, width: prefs.windowWidth, height: prefs.windowHeight, top: prefs.top, fullscreen: prefs.fullscreen});
    }
    function sendCommand(command) {
        if (command === 'list-cameras') web.runJavaScript('if(window.nicotineListCameras) window.nicotineListCameras();');
    }
    function updatePicker(cameras) { web.runJavaScript('if(window.nicotineCameras) window.nicotineCameras(' + JSON.stringify(cameras) + ');'); }
    function restoreFrame(frame) {
        if (frame.width >= minimumWidth && frame.width <= 8192) { prefs.windowWidth = frame.width; width = frame.width; }
        if (frame.height >= minimumHeight && frame.height <= 8192) { prefs.windowHeight = frame.height; height = frame.height; }
        if (typeof frame.x === 'number') { prefs.windowX = frame.x; x = frame.x; }
        if (typeof frame.y === 'number') { prefs.windowY = frame.y; y = frame.y; }
        if (typeof frame.top === 'boolean') prefs.top = frame.top;
        if (typeof frame.fullscreen === 'boolean') prefs.fullscreen = frame.fullscreen;
    }
    function focusContent(value) {
        root.compact = value; prefs.sync();
        if (value) constrainVideo();
        web.runJavaScript(root.focusFunction + '(' + value + ');');
    }
    Timer { interval: 500; running: true; onTriggered: { root.placed = true; root.constrainVideo(); if (prefs.fullscreen) root.showFullScreen(); } }
    Timer { interval: 500; running: true; repeat: true; onTriggered: root.saveFrame() }
    onClosing: {
        saveFrame(); prefs.sync();
        var finalFrame = placed ? ['closed', prefs.windowX, prefs.windowY, prefs.windowWidth, prefs.windowHeight] : ['closed'];
        placement.setValue('frame_' + root.placementToken, finalFrame.join('|')); placement.sync();
        if (sessionManager) sessionManager.closed(windowKey);
    }
    ${session ? '' : `WebEngineProfile {
        id: profile
        storageName: ${JSON.stringify("nicotine-" + (app.browserProfile?.id || app.id))}
        offTheRecord: ${Boolean(app.browserProfile?.ephemeral || app.engineTest || app.uiTest)}
        persistentStoragePath: ${JSON.stringify(app.browserProfile?.directory || `${app.directory}/browser`)}
        cachePath: ${JSON.stringify(app.browserProfile?.cache || `${app.directory}/cache`)}
        persistentCookiesPolicy: WebEngineProfile.${app.browserProfile?.ephemeral || app.engineTest || app.uiTest ? 'NoPersistentCookies' : 'ForcePersistentCookies'}
    }`}
    MouseArea {
        id: windowHover
        anchors.fill: parent
        z: 4
        acceptedButtons: Qt.NoButton
        hoverEnabled: true
        onEntered: web.runJavaScript('if(window.nicotineViewHover) window.nicotineViewHover(true);')
        onExited: web.runJavaScript('if(window.nicotineViewHover) window.nicotineViewHover(false);')
    }
    Item {
        visible: !pickerWindow && (windowHover.containsMouse || appMenu.opened)
        z: 2
        anchors.top: parent.top; anchors.right: parent.right
        anchors.topMargin: ${app.menuTop}; anchors.rightMargin: 8
        width: 120; height: 36
        MouseArea {
            anchors.left: parent.left; width: 80; height: parent.height
            cursorShape: Qt.SizeAllCursor
            onPressed: root.startSystemMove()
        }
        ToolButton {
            text: "☰"; anchors.right: parent.right; width: 36; height: 36
            background: Rectangle { color: "#aa182028"; radius: 6 }
            contentItem: Text { text: "☰"; color: "white"; font.pixelSize: 22; horizontalAlignment: Text.AlignHCenter; verticalAlignment: Text.AlignVCenter }
            onClicked: appMenu.open()
            Menu {
                id: appMenu
                MenuItem { text: ${JSON.stringify(app.focusLabel || '')}; visible: ${Boolean(app.focusLabel)} && !root.compact; onTriggered: { root.focusContent(true); appMenu.close(); } }
                MenuItem { text: ${JSON.stringify(app.chooseLabel)}; onTriggered: { if (root.sessionManager) root.sessionManager.model.openPicker(); else { root.focusContent(false); web.url = ${JSON.stringify(app.homeURL)}; } appMenu.close(); } }
                MenuItem { text: "Reload"; onTriggered: { web.reload(); appMenu.close(); } }
                MenuSeparator {}
                ToggleMenuItem { text: root.compositorGestures ? ${JSON.stringify(menuLabels.topmost + " (use desktop window rules)")} : ${JSON.stringify(menuLabels.topmost)}; enabled: root.windowCapabilities.alwaysOnTop; checked: root.windowCapabilities.alwaysOnTop && prefs.top; onTriggered: { prefs.top = checked; prefs.sync(); } }
                ToggleMenuItem { text: ${JSON.stringify(menuLabels.startup)}; checked: root.sessionManager ? root.sessionManager.loginStartup : prefs.startup; onTriggered: { if (root.sessionManager) root.sessionManager.loginStartup = checked; else { prefs.startup = checked; prefs.sync(); } } }
                MenuItem { text: ${JSON.stringify(menuLabels.about)}; onTriggered: { appMenu.close(); aboutDialog.open(); } }
                MenuSeparator {}
                MenuItem { text: root.sessionManager ? "Close window" : "Quit"; onTriggered: root.close() }
                MenuItem { text: "Quit app"; visible: !!root.sessionManager; onTriggered: root.sessionManager.model.quit() }
            }
        }
    }
    ${app.includeUpdateMenu && app.updateMenuPaths ? `UpdateMenu {
        menu: appMenu
        position: 6
        statePath: ${JSON.stringify(app.updateMenuPaths.state)}
        requestPath: ${JSON.stringify(app.updateMenuPaths.request)}
    }` : ''}
    WebEngineView {
        id: web
        anchors.fill: parent
        anchors.topMargin: root.pickerWindow ? 36 : 0
        profile: ${session ? 'root.sessionManager.browserProfile' : 'profile'}
        settings.playbackRequiresUserGesture: false
        settings.fullScreenSupportEnabled: true
        Component.onCompleted: {
            var script = WebEngine.script();
            script.name = "Nicotine page customization";
            script.injectionPoint = WebEngineScript.DocumentReady;
            script.worldId = WebEngineScript.MainWorld;
            script.runsOnSubFrames = false;
            script.sourceCode = root.focusFunction + '(' + root.compact + ',' + JSON.stringify(root.cameraInfo) + ');';
            if (!root.pickerWindow) userScripts.insert(script);
            if (root.pickerWindow) { loadHtml(root.sessionManager.pickerHTML, ${JSON.stringify(app.homeURL)}); return; }
            ${app.engineTest || app.uiTest ? `loadHtml(${JSON.stringify(app.engineTest ? app.engineHTML : app.uiTestHTML)}, '${app.homeURL}')` : `url = ${JSON.stringify(app.homeURL)}`};
        }
        onNewWindowRequested: function(request) { web.acceptAsNewWindow(request); }
        onFullScreenRequested: function(request) { request.accept(); } // Camera fills the view; keep the saved app window.
        onJavaScriptConsoleMessage: function(level, message, lineNumber, sourceID) {
            if (!String(web.url).startsWith(${JSON.stringify(app.origin + "/")})) return;
            if (root.sessionManager && message.indexOf('nicotine-window:') === 0) root.sessionManager.model.message(root.windowKey, message.slice(16));
            if (message === 'nicotine-window:content-visible') root.contentVisible = true;
            if (message === 'nicotine-window:content-hidden') root.contentVisible = false;
            // Linux gestures are handled synchronously by Qt pointer handlers below.

            if (message === 'nicotine-window:exit-fullscreen' && root.visibility === Window.FullScreen) root.setFullScreen(false);
        }
        onLoadingChanged: function(loadRequest) {
            if (loadRequest.status === WebEngineView.LoadSucceededStatus) {
                web.runJavaScript('if(window.nicotineViewHover) window.nicotineViewHover(' + windowHover.containsMouse + ');');
            }
            if (!${app.uiTest} && loadRequest.status === WebEngineView.LoadStartedStatus) root.contentVisible = false;
            if (${app.engineTest} && loadRequest.status === WebEngineView.LoadSucceededStatus) {
                runJavaScript(${JSON.stringify(app.engineProbe)}, function(value) {
                    console.log("Nicotine engine capabilities: " + value);
                    var result = JSON.parse(value);
                    Qt.exit(result.webrtc === 'function' && result.h264 ? 0 : 1);
                });
            }
        }
    }
    Item {
        anchors.fill: parent
        enabled: !root.pickerWindow && root.contentVisible && root.compact
        // Leave the resize edges exclusively to their MouseAreas.
        anchors.leftMargin: 8; anchors.rightMargin: 8; anchors.topMargin: 8
        anchors.bottomMargin: ${app.controlsMargin} // Keep page controls clickable.
        z: 1
        DragHandler {
            enabled: !root.resizeStart
            target: null
            acceptedButtons: Qt.LeftButton
            property var windowDrag: null
            onActiveChanged: {
                if (active && root.visibility === Window.Windowed) {
                    if (root.compositorGestures) {
                        root.startSystemMove();
                        return;
                    }
                    var point = parent.mapToGlobal(centroid.position.x, centroid.position.y);
                    windowDrag = {x: root.x, y: root.y, pointerX: point.x, pointerY: point.y};
                } else { windowDrag = null; root.saveFrame(); }
            }
            onCentroidChanged: {
                if (!active || !windowDrag) return;
                var point = parent.mapToGlobal(centroid.position.x, centroid.position.y);
                root.x = windowDrag.x + point.x - windowDrag.pointerX;
                root.y = windowDrag.y + point.y - windowDrag.pointerY;
            }
        }
        TapHandler {
            enabled: !root.resizeStart
            acceptedButtons: Qt.LeftButton
            onDoubleTapped: root.setFullScreen(root.visibility !== Window.FullScreen)
        }
    }
    Repeater {
        model: [Qt.TopEdge | Qt.LeftEdge, Qt.TopEdge, Qt.TopEdge | Qt.RightEdge,
                Qt.LeftEdge, Qt.RightEdge, Qt.BottomEdge | Qt.LeftEdge, Qt.BottomEdge, Qt.BottomEdge | Qt.RightEdge]
        MouseArea {
            required property int modelData
            // Above windowHover as well as the video: it must not mask cursors.
            z: 5
            hoverEnabled: true
            x: (modelData & Qt.LeftEdge) ? 0 : (modelData & Qt.RightEdge) ? root.width - 8 : 8
            y: (modelData & Qt.TopEdge) ? 0 : (modelData & Qt.BottomEdge) ? root.height - 8 : 8
            width: (modelData & (Qt.LeftEdge | Qt.RightEdge)) ? 8 : root.width - 16
            height: (modelData & (Qt.TopEdge | Qt.BottomEdge)) ? 8 : root.height - 16
            cursorShape: (modelData === (Qt.TopEdge | Qt.LeftEdge) || modelData === (Qt.BottomEdge | Qt.RightEdge)) ? Qt.SizeFDiagCursor
                : (modelData === (Qt.TopEdge | Qt.RightEdge) || modelData === (Qt.BottomEdge | Qt.LeftEdge)) ? Qt.SizeBDiagCursor
                : (modelData & (Qt.LeftEdge | Qt.RightEdge)) ? Qt.SizeHorCursor : Qt.SizeVerCursor
            enabled: root.visibility === Window.Windowed
            preventStealing: true
            onPressed: function(mouse) { root.beginResize(modelData, mapToGlobal(mouse.x, mouse.y)); }
            onPositionChanged: function(mouse) { if (pressed) root.resizeVideo(mapToGlobal(mouse.x, mouse.y)); }
            onReleased: root.finishResize()
            onCanceled: root.finishResize()
        }
    }
    Timer { interval: 20000; running: ${app.engineTest}; onTriggered: Qt.exit(1) }
}
`;
}
