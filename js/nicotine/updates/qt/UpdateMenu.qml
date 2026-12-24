import QtQuick
import QtQuick.Window
import QtQuick.Controls
import Qt.labs.settings

QtObject {
    id: updates
    required property var menu
    required property string statePath
    required property string requestPath
    property bool shiftHeld: false
    property bool nativeTitlebar: false
    property int position: 0
    property var values: ({})
    property var state: Settings { fileName: updates.statePath }
    property var requests: Settings { fileName: updates.requestPath }
    property var owner: menu && menu.parent ? menu.parent.Window.window : null
    signal dismissed()

    function keyPressed(event) {
        shiftHeld = event.key === Qt.Key_Shift || !!(event.modifiers & Qt.ShiftModifier);
    }
    function keyReleased(event) {
        shiftHeld = event.key !== Qt.Key_Shift && !!(event.modifiers & Qt.ShiftModifier);
    }
    function refresh() {
        state.sync();
        try { values = JSON.parse(decodeURIComponent(String(state.value("snapshot", "%7B%7D")))); }
        catch (error) { values = {error:"Cannot read update settings."}; }
    }
    function send(action) {
        // Keep rapid actions until the parent acknowledges them. A Close must
        // not overwrite the preference change immediately before it.
        requests.sync();
        var events = [];
        try { events = JSON.parse(decodeURIComponent(String(requests.value("events", "%5B%5D")))); } catch (error) {}
        events = events.filter(function(event) { return event.token > (values.ack || 0); });
        if (events.length >= 64) return;
        var token = Number(requests.value("sequence", 0)) + 1;
        events.push({token:token, action:action});
        requests.setValue("events", encodeURIComponent(JSON.stringify(events)));
        requests.setValue("sequence", token);
        requests.sync();
    }
    function open() {
        if (menu) menu.close();
        refresh();
        send("open-settings");
    }
    property var item: MenuItem {
        visible: !!updates.values.version
        height: visible ? implicitHeight : 0
        text: "Update available…"
        font.bold: !!(updates.values.menu && updates.values.menu.attention)
        onTriggered:updates.open()
    }
    property var dialog: Dialog {
        parent: updates.owner ? updates.owner.contentItem : null
        title: "Updates"
        modal: true
        focus: true
        width: Math.min(520, parent ? parent.width - 24 : 520)
        height: implicitHeight
        x: parent ? (parent.width - width) / 2 : 0
        y: parent ? (parent.height - height) / 2 : 0
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        onClosed: { updates.shiftHeld=false; updates.send("close-dialog"); updates.dismissed(); }
        Connections {
            target: updates.owner
            function onActiveChanged() { if(!updates.owner.active) updates.shiftHeld=false; }
        }
        contentItem: Column {
            Keys.priority: Keys.BeforeItem
            Keys.onPressed: event => updates.keyPressed(event)
            Keys.onReleased: event => updates.keyReleased(event)
            HoverHandler {
                onPointChanged: updates.shiftHeld = !!(point.modifiers & Qt.ShiftModifier)
            }
            spacing: 4
            Column {
                width: parent.width
                spacing: 4
                CheckBox {
                    text: "Follow global settings"
                    checked: updates.values.followGlobal !== false
                    onClicked: updates.send("follow-global")
                }
                Label {
                    width: parent.width; wrapMode: Text.Wrap
                    text: "<a href='settings'>Updates in Settings</a>"
                    onLinkActivated: updates.send("open-settings")
                }
                CheckBox {
                    text: "Auto-update"
                    checked: updates.values.automatic !== false
                    enabled: updates.values.followGlobal === false
                    onClicked: updates.send("auto-update")
                }
                CheckBox {
                    text: "Restart when an update is ready"
                    checked: updates.values.prompt === true
                    enabled: updates.values.followGlobal === false && updates.values.automatic !== false
                    onClicked: updates.send("prompt-update")
                }
                Label { text: "Nicotine v" + (updates.values.runtime || "—") + " · " + (updates.values.distribution || "App") + " v" + (updates.values.installed || "—") }
                Label {
                    width: parent.width; wrapMode: Text.Wrap
                    text: "Source: <a href='source'>nicotine.thingcontrol.com</a>"
                    onLinkActivated: updates.send("open-source")
                }
                Label {
                    width: parent.width; wrapMode: Text.Wrap
                    text: "Last checked: " + (updates.values.lastChecked ? new Date(updates.values.lastChecked).toLocaleString() : "Never")
                }
                Label {
                    width: parent.width; wrapMode: Text.Wrap
                    text: updates.values.busy ? "Checking…"
                        : updates.values.version ? (updates.values.ready ? (updates.values.nextLaunch ? "Ready for next launch: v" : "Ready to update: v") : "Available: v") + updates.values.version
                        : updates.values.lastChecked && !updates.values.error ? "This app is up to date." : ""
                }
                Label {
                    width: parent.width; wrapMode: Text.Wrap
                    visible: !!updates.values.error; text: updates.values.error || ""
                    color: "#b33"
                }
                Flow {
                    width: parent.width; spacing: 8
                    Button { text:"Check now"; enabled:!updates.values.busy; onClicked:updates.send("check-updates") }
                    Button {
                        text: updates.shiftHeld ? "Update anyway" : updates.values.version ? "Update to v" + updates.values.version : "Update"
                        enabled: !updates.values.busy && (updates.shiftHeld || !!updates.values.version && !(updates.values.nextLaunch && updates.values.ready))
                        onClicked: updates.send(updates.shiftHeld ? "update-anyway" : "update-now")
                    }
                }
            }
        }
        footer: null
        header: Item {
            Keys.priority: Keys.BeforeItem
            Keys.onPressed: event => updates.keyPressed(event)
            Keys.onReleased: event => updates.keyReleased(event)
            implicitHeight: updates.nativeTitlebar ? 0 : 40
            visible: !updates.nativeTitlebar
            Label {
                anchors.left: parent.left
                anchors.leftMargin: 16
                anchors.verticalCenter: parent.verticalCenter
                text: "Updates"
                font.bold: true
            }
            ToolButton {
                anchors.right: parent.right
                anchors.rightMargin: 4
                anchors.verticalCenter: parent.verticalCenter
                text: "×"
                Accessible.name: "Close Updates"
                ToolTip.visible: hovered
                ToolTip.text: "Close Updates"
                onClicked: dialog.close()
            }
        }
    }
    property var timer: Timer {
        interval: 500
        repeat: true
        running: true
        onTriggered: updates.refresh()
    }
    Component.onCompleted: {
        if (menu) menu.insertItem(position, item);
        refresh();
    }
}
