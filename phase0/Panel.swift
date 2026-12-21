import Cocoa

final class Probe: NSObject, NSApplicationDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let popover = NSPopover()
    let label = NSTextField(labelWithString: "监控面板")
    var ticks = 0
    func applicationDidFinishLaunching(_ notification: Notification) {
        item.button?.title = "监控试验"
        item.button?.target = self
        item.button?.action = #selector(toggle)
        let vc = NSViewController()
        vc.view = NSView(frame: NSRect(x: 0, y: 0, width: 300, height: 100))
        label.frame = NSRect(x: 20, y: 30, width: 260, height: 30)
        vc.view.addSubview(label)
        popover.contentViewController = vc
        popover.behavior = .transient
        popover.animates = false
        Timer.scheduledTimer(withTimeInterval: 0.25, repeats: true) { [weak self] _ in
            guard let self else { return }
            self.ticks += 1
            self.label.stringValue = "刷新 \(self.ticks)"
        }
        if CommandLine.arguments.contains("--probe") {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.4) { self.toggle() }
            DispatchQueue.main.asyncAfter(deadline: .now() + 1.4) {
                print("shown=\(self.popover.isShown), ticks=\(self.ticks)")
                self.toggle()
                print("closed=\(!self.popover.isShown)")
                NSApp.terminate(nil)
            }
        }
    }
    @objc func toggle() {
        if popover.isShown { popover.close() }
        else if let button = item.button { popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY) }
    }
}
let app = NSApplication.shared
let delegate = Probe()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
