import QtQuick
import QtQuick.Controls
import QtQuick.Layouts
import Qt.labs.settings

ApplicationWindow {
    id: root
    visible: true
    width: 640
    height: 720
    title: state.title || "Settings"
    property string geometryPath: ""
    Settings { fileName: root.geometryPath; category: "Window"; property alias x: root.x; property alias y: root.y; property alias width: root.width; property alias height: root.height }
    property var state: ({rows: [], section: "overview"})
    property var pending: []
    property int token: 0
    property string previous: ""
    property string sectionName: "overview"
    Settings { id: incoming; fileName: Qt.resolvedUrl("state.ini").toString().replace(/^file:\/\//, ""); property string snapshot: "" }
    Settings { id: outgoing; fileName: Qt.resolvedUrl("request.ini").toString().replace(/^file:\/\//, ""); property string events: "" }
    function send(id, value) {
        pending.push({token: ++token, id: id, value: value});
        outgoing.events = encodeURIComponent(JSON.stringify(pending));
        outgoing.sync();
    }
    function refresh() {
        incoming.sync();
        if (!incoming.snapshot || incoming.snapshot === previous) return;
        previous = incoming.snapshot;
        try {
            var updated = JSON.parse(decodeURIComponent(previous));
            pending = pending.filter(function(event) { return event.token > updated.ack; });
            // Acknowledgements must not replace controls while the user types.
            if (JSON.stringify(updated.rows) !== JSON.stringify(state.rows)) rows.model = updated.rows;
            state = updated;
            sectionName = updated.section;
            if (updated.confirmation && !confirm.visible) confirm.open();
        } catch (error) { status.text = String(error); }
    }
    Timer { interval: 200; running: true; repeat: true; onTriggered: root.refresh() }
    Component.onCompleted: refresh()
    onClosing: Qt.quit()
    ColumnLayout {
        anchors.fill: parent
        anchors.margins: 16
        spacing: 10
        Item {
            Layout.fillWidth: true
            implicitHeight: Math.max(search.implicitHeight, scopeBar.implicitHeight)
            TextField { id: search; anchors.left: parent.left; anchors.verticalCenter: parent.verticalCenter; width: Math.min(150, parent.width * 0.23); placeholderText: "Search settings"; onTextEdited: root.send("search", text) }
            RowLayout {
            id: scopeBar
            anchors.horizontalCenter: parent.horizontalCenter
            anchors.verticalCenter: parent.verticalCenter
            spacing: 4
            Label { text: "Apply to"; enabled: !!root.state.scope && root.state.scope.enabled === true }
            ButtonGroup { id: scopeGroup }
            RadioButton {
                text: root.state.scope && root.state.scope.owner ? root.state.scope.owner.title : "This app"
                ButtonGroup.group: scopeGroup
                enabled: !!root.state.scope && root.state.scope.appEnabled === true
                checked: !!root.state.scope && root.state.scope.value === "app"
                onClicked: root.send("scope", "app")
            }
            RadioButton {
                text: "All apps"
                ButtonGroup.group: scopeGroup
                enabled: !!root.state.scope && root.state.scope.allEnabled === true
                checked: !!root.state.scope && root.state.scope.value === "all"
                onClicked: root.send("scope", "all")
            }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            spacing: 16
            ColumnLayout {
                Layout.preferredWidth: 132
                Layout.alignment: Qt.AlignTop
                Repeater {
                    model: root.state.sections || []
                    delegate: Button {
                        required property var modelData
                        Layout.fillWidth: true
                        text: modelData.title
                        checkable: true
                        checked: root.sectionName === modelData.id && !root.state.query
                        onClicked: { search.text = ""; root.send("section", modelData.id); }
                    }
                }
            }
        ScrollView {
            Layout.fillWidth: true
            Layout.fillHeight: true
            contentWidth: availableWidth
            ColumnLayout {
                width: parent.width
                spacing: 8
                Repeater {
                    id: rows
                    model: []
                    delegate: ColumnLayout {
                        required property var modelData
                        Layout.fillWidth: true
                        property var row: modelData
                        Rectangle { Layout.fillWidth: true; implicitHeight: 1; color: root.palette.mid; visible: row.type === "separator" }
                        Label { Layout.fillWidth: true; text: row.label; wrapMode: Text.Wrap; visible: ["label", "text", "choice"].indexOf(row.type) >= 0 }
                        TextField { Layout.fillWidth: true; visible: row.type === "text"; text: row.type === "text" ? row.value : ""; onEditingFinished: { if (text !== row.value) root.send(row.id, text); } }
                        CheckBox {
                            visible: row.type === "check"
                            text: row.label
                            tristate: row.id === "debug-category:all"
                            checkState: row.mixed ? Qt.PartiallyChecked : row.value === true ? Qt.Checked : Qt.Unchecked
                            nextCheckState: function() { return checkState === Qt.Checked ? Qt.Unchecked : Qt.Checked; }
                            enabled: row.enabled !== false
                            onClicked: root.send(row.id, checkState === Qt.Checked)
                        }
                        ComboBox { Layout.fillWidth: true; visible: row.type === "choice"; model: row.options || []; textRole: "label"; currentIndex: { var options = row.options || []; for (var n = 0; n < options.length; ++n) if (options[n].value === row.value) return n; return -1; } onActivated: root.send(row.id, row.options[index].value) }
                        Button { visible: row.type === "button"; text: row.label; palette.button: row.id === "restore" ? "white" : root.palette.button; palette.buttonText: row.id === "restore" ? "#b34a4a" : root.palette.buttonText; enabled: row.enabled !== false; onClicked: root.send(row.id) }
                    }
                }
            }
        }
        }
        Label { id: status; Layout.fillWidth: true; wrapMode: Text.Wrap; text: root.state.error || root.state.notice || "" }
        Button { Layout.alignment: Qt.AlignRight; text: "Close"; onClicked: root.close() }
    }
    Dialog {
        id: confirm
        anchors.centerIn: parent
        width: Math.min(480, root.width - 40)
        title: root.state.confirmationTitle || ""
        modal: true
        footer: DialogButtonBox {
            Button { text: root.state.confirmationButton || "OK"; DialogButtonBox.buttonRole: DialogButtonBox.AcceptRole }
            Button { text: "Cancel"; DialogButtonBox.buttonRole: DialogButtonBox.RejectRole }
            onAccepted: confirm.accept()
            onRejected: confirm.reject()
        }
        Label { width: parent.width; text: root.state.confirmation || ""; wrapMode: Text.Wrap }
        onAccepted: root.send("confirm-action")
        onRejected: root.send("cancel-confirmation")
    }
}
