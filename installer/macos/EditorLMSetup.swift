import AppKit

// The installer runs as the logged-in user. Only individual system operations
// request administrator authorization through the worker's AppleScript helper.
func parseInstallerStep(_ line: String) -> (Int, String)? {
    guard line.hasPrefix("Step "), let separator = line.range(of: ": ") else { return nil }
    let words = line[..<separator.lowerBound].split(separator: " ")
    guard words.count == 4, words[0] == "Step", words[2] == "of", words[3] == "12",
          let number = Int(words[1]), (1...12).contains(number) else { return nil }
    return (number, String(line[separator.upperBound...]))
}

final class SetupDelegate: NSObject, NSApplicationDelegate, NSWindowDelegate {
    private var window: NSWindow!
    private let heading = NSTextField(labelWithString: "Install EditorLM")
    private let detail = NSTextField(wrappingLabelWithString: "Set up EditorLM and its document tools on this Mac.")
    private let activity = NSTextField(labelWithString: "An internet connection is required.")
    private let elapsed = NSTextField(labelWithString: "")
    private let progress = NSProgressIndicator()
    private let spinner = NSProgressIndicator()
    private let action = NSButton(title: "Install", target: nil, action: nil)
    private let logs = NSButton(title: "Show installation log", target: nil, action: nil)
    private var worker: Process?
    private var outputPipe: Pipe?
    private var pending = Data()
    private var started: Date?
    private var timer: Timer?
    private var running = false
    private var step = 0
    private var stage = "Preparing installation"
    private var waiting = false
    private var logURL: URL {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown"
        return FileManager.default.homeDirectoryForCurrentUser
            .appendingPathComponent("Library/Logs/EditorLM/install-\(version).log")
    }

    func applicationDidFinishLaunching(_ notification: Notification) {
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 620, height: 310),
                          styleMask: [.titled, .closable, .miniaturizable], backing: .buffered, defer: false)
        window.title = "EditorLM Setup"
        window.delegate = self
        window.center()
        heading.font = .boldSystemFont(ofSize: 24)
        detail.font = .systemFont(ofSize: 14)
        activity.textColor = .secondaryLabelColor
        elapsed.textColor = .secondaryLabelColor
        progress.isIndeterminate = false
        progress.minValue = 0
        progress.maxValue = 12
        progress.doubleValue = 0
        spinner.style = .spinning
        spinner.controlSize = .small
        spinner.isDisplayedWhenStopped = false
        action.target = self
        action.action = #selector(performAction)
        action.keyEquivalent = "\r"
        logs.target = self
        logs.action = #selector(showLog)
        let view = window.contentView!
        let controls: [(NSView, NSRect)] = [
            (heading, NSRect(x: 28, y: 247, width: 564, height: 35)),
            (detail, NSRect(x: 28, y: 182, width: 564, height: 53)),
            (progress, NSRect(x: 28, y: 153, width: 564, height: 18)),
            (spinner, NSRect(x: 28, y: 115, width: 18, height: 18)),
            (activity, NSRect(x: 54, y: 110, width: 538, height: 26)),
            (elapsed, NSRect(x: 28, y: 79, width: 564, height: 24)),
            (logs, NSRect(x: 22, y: 23, width: 190, height: 32)),
            (action, NSRect(x: 466, y: 23, width: 130, height: 32))
        ]
        for (control, frame) in controls { control.frame = frame; view.addSubview(control) }
        logs.isEnabled = FileManager.default.fileExists(atPath: logURL.path)
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
    }

    @objc private func performAction() {
        if worker != nil { NSApp.terminate(nil); return }
        guard let resources = Bundle.main.resourceURL else { finish(1); return }
        let script = resources.appendingPathComponent("payload/Install EditorLM.command")
        guard FileManager.default.fileExists(atPath: script.path) else { finish(1); return }
        let task = Process()
        let pipe = Pipe()
        task.executableURL = URL(fileURLWithPath: "/bin/bash")
        task.arguments = [script.path]
        task.currentDirectoryURL = script.deletingLastPathComponent()
        task.standardInput = FileHandle.nullDevice
        task.standardOutput = pipe
        task.standardError = pipe
        // Never inherit installer/root HOME or caller-provided Python/loader overrides.
        task.environment = ["HOME": FileManager.default.homeDirectoryForCurrentUser.path,
                            "USER": NSUserName(), "LOGNAME": NSUserName(),
                            "PATH": "/usr/bin:/bin:/usr/sbin:/sbin", "TMPDIR": NSTemporaryDirectory(),
                            "EDITORLM_GUI_INSTALLER": "1"]
        pipe.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let data = handle.availableData
            if data.isEmpty { handle.readabilityHandler = nil; return }
            DispatchQueue.main.async { self?.consume(data) }
        }
        task.terminationHandler = { [weak self] process in
            DispatchQueue.main.async { self?.finish(process.terminationStatus) }
        }
        worker = task
        outputPipe = pipe
        running = true
        started = Date()
        heading.stringValue = "Installing EditorLM"
        detail.stringValue = stage
        action.isEnabled = false
        spinner.startAnimation(nil)
        activity.stringValue = "Installation is running. Keep this window open."
        timer = Timer.scheduledTimer(withTimeInterval: 1, repeats: true) { [weak self] _ in
            guard let self = self, let started = self.started else { return }
            let seconds = Int(Date().timeIntervalSince(started))
            self.elapsed.stringValue = "Elapsed: \(seconds / 60)m \(seconds % 60)s"
            self.logs.isEnabled = FileManager.default.fileExists(atPath: self.logURL.path)
        }
        do { try task.run() } catch { finish(1) }
    }

    private func consume(_ data: Data) {
        guard running else { return }
        pending.append(data)
        while let end = pending.firstIndex(of: 10) {
            let line = String(decoding: pending[..<end], as: UTF8.self).trimmingCharacters(in: .whitespacesAndNewlines)
            pending.removeSubrange(...end)
            if let (number, name) = parseInstallerStep(line) {
                step = max(step, number)
                stage = name
                detail.stringValue = "Step \(step) of 12: \(stage)"
                progress.doubleValue = Double(step - 1) // Completion requires exit status zero.
            } else if line.hasPrefix("EDITORLM_WAITING:") {
                let message = String(line.dropFirst("EDITORLM_WAITING:".count)).trimmingCharacters(in: .whitespaces)
                waiting = !message.isEmpty
                activity.stringValue = waiting ? message : "Installation is running. Keep this window open."
                if waiting {
                    // Required dialogs belong to other processes (consent,
                    // administrator authorization or VS Code). Yield the setup
                    // window so it cannot obscure the action being requested.
                    window.orderBack(nil)
                    NSApp.requestUserAttention(.informationalRequest)
                }
            }
        }
        if pending.count > 65536 { pending.removeAll(keepingCapacity: true) }
    }

    private func finish(_ status: Int32) {
        running = false
        timer?.invalidate()
        spinner.stopAnimation(nil)
        action.title = "Close"
        action.isEnabled = true
        action.action = #selector(closeWindow)
        logs.isEnabled = FileManager.default.fileExists(atPath: logURL.path)
        if status == 0 {
            heading.stringValue = "EditorLM is ready"
            detail.stringValue = "Continue in the EditorLM window to sign in and choose your project."
            let warningURL = FileManager.default.homeDirectoryForCurrentUser
                .appendingPathComponent("Library/Application Support/EditorLM/state/libreoffice-unavailable.txt")
            if let warning = try? String(contentsOf: warningURL, encoding: .utf8) {
                heading.stringValue = "EditorLM is ready with a limitation"
                detail.stringValue = warning.trimmingCharacters(in: .whitespacesAndNewlines)
                activity.stringValue = "Continue in EditorLM. LibreOffice was not installed."
            } else {
                activity.stringValue = "Installation completed successfully."
            }
            progress.doubleValue = 12
        } else if status == 77 {
            let hebrew = Locale.preferredLanguages.first?.hasPrefix("he") ?? false
            heading.stringValue = hebrew ? "נדרשת הרשאה להתקנה" : "Installation permission is required"
            detail.stringValue = hebrew
                ? "הגדרות המערכת > פרטיות ואבטחה > ניהול יישומים: הפעל את EditorLM Setup."
                : "System Settings > Privacy & Security > App Management: enable EditorLM Setup."
            activity.stringValue = hebrew
                ? "לאחר האישור, סגור ופתח שוב את EditorLM Setup."
                : "After approval, close and reopen EditorLM Setup."
        } else {
            heading.stringValue = "Installation did not complete"
            detail.stringValue = "Stopped while: \(stage). Your installation log contains the details."
            activity.stringValue = "Share the log for help, or report the problem at app.editorlm.com/support/report."
        }
    }

    @objc private func showLog() { NSWorkspace.shared.activateFileViewerSelecting([logURL]) }
    @objc private func closeWindow() { NSApp.terminate(nil) }
    func windowShouldClose(_ sender: NSWindow) -> Bool { return !running }
    func applicationShouldTerminate(_ sender: NSApplication) -> NSApplication.TerminateReply {
        return running ? .terminateCancel : .terminateNow
    }
    func applicationShouldTerminateAfterLastWindowClosed(_ sender: NSApplication) -> Bool { return true }
}

if CommandLine.arguments.contains("--self-test") {
    precondition(parseInstallerStep("Step 1 of 12: VS Code")?.0 == 1)
    precondition(parseInstallerStep("Step 12 of 12: Opening EditorLM")?.1 == "Opening EditorLM")
    for invalid in ["Step 0 of 12: Invalid", "Step 13 of 12: Invalid", "Step 1 of 10: Invalid", "download output"] {
        precondition(parseInstallerStep(invalid) == nil)
    }
    print("Native installer progress parser passed.")
    exit(0)
}

let application = NSApplication.shared
let delegate = SetupDelegate()
application.setActivationPolicy(.regular)
application.delegate = delegate
application.run()
