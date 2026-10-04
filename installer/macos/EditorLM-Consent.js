ObjC.import("Cocoa");

function checkbox(title, y) {
  const control = $.NSButton.alloc.initWithFrame($.NSMakeRect(0, y, 620, 24));
  control.setButtonType($.NSSwitchButton);
  control.title = title;
  return control;
}

// osascript is a separate process from the setup window. Give its required
// dialogs their own foreground application and a level above normal windows.
function presentModal(alert) {
  const app = $.NSApplication.sharedApplication;
  app.setActivationPolicy($.NSApplicationActivationPolicyRegular);
  const window = alert.window;
  window.level = $.NSModalPanelWindowLevel;
  window.center;
  app.activateIgnoringOtherApps(true);
  window.makeKeyAndOrderFront(null);
  window.orderFrontRegardless;
  return Number(alert.runModal);
}

function requestConsent() {
  const alert = $.NSAlert.alloc.init;
  alert.messageText = "Before installing EditorLM";
  alert.informativeText = "Confirm both usage conditions. These acknowledgements do not authorize a future token purchase.";
  alert.addButtonWithTitle("Install EditorLM");
  alert.addButtonWithTitle("Cancel");

  const view = $.NSView.alloc.initWithFrame($.NSMakeRect(0, 0, 620, 70));
  const localTools = checkbox("I allow EditorLM's local tools to process sources and prepare documents on this computer.", 40);
  const tokens = checkbox("Embeddings and semantic search consume EditorLM tokens under my EditorLM plan.", 8);
  view.addSubview(localTools);
  view.addSubview(tokens);
  alert.accessoryView = view;

  while (true) {
    const response = presentModal(alert);
    if (response !== 1000) return "cancelled";
    if (Number(localTools.state) === 1 && Number(tokens.state) === 1) return "accepted";

    const warning = $.NSAlert.alloc.init;
    warning.messageText = "Select both conditions";
    warning.informativeText = "Both acknowledgements are required to install EditorLM.";
    warning.addButtonWithTitle("Return");
    presentModal(warning);
  }
}

requestConsent();
