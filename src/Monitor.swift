import Cocoa
import WebKit

final class Monitor: NSObject, NSApplicationDelegate {
    let item = NSStatusBar.system.statusItem(withLength: NSStatusItem.variableLength)
    let popover = NSPopover()
    let web = WKWebView(frame: NSRect(x: 0, y: 0, width: 405, height: 650))
    var loaded = false
    func applicationDidFinishLaunching(_ notification: Notification) {
        item.button?.image = NSImage(systemSymbolName: "gauge.with.dots.needle.50percent", accessibilityDescription: "研发监控")
        item.button?.toolTip = "研发监控 · 点击显示或收起"
        item.button?.target = self
        item.button?.action = #selector(statusClick)
        item.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])
        let controller = NSViewController()
        controller.view = web
        popover.contentViewController = controller
        popover.contentSize = NSSize(width: 405, height: 650)
        popover.behavior = .transient
        popover.animates = false
        if CommandLine.arguments.contains("--probe") {
            DispatchQueue.main.asyncAfter(deadline: .now()+0.5) { self.toggle() }
            DispatchQueue.main.asyncAfter(deadline: .now()+2) {
                self.web.evaluateJavaScript("[document.getElementById('connection')?.innerText,document.getElementById('agentSummary')?.innerText,document.querySelectorAll('#agents .activity-row').length,document.getElementById('pressure')?.innerText,'overflow='+Math.max(0,document.documentElement.scrollWidth-document.documentElement.clientWidth)].join(' | ')") { value, _ in
                    print("visible=\(self.popover.isShown) connection=\(value ?? "unavailable")")
                    self.toggle()
                    DispatchQueue.main.asyncAfter(deadline: .now()+0.5) {
                        print("closed=\(!self.popover.isShown)")
                        NSApp.terminate(nil)
                    }
                }
            }
        }
    }
    @objc func statusClick() {
        if NSApp.currentEvent?.type == .rightMouseUp {
            let menu = NSMenu()
            let quit = NSMenuItem(title: "退出监控", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "")
            quit.target = NSApp
            menu.addItem(quit)
            item.menu = menu
            item.button?.performClick(nil)
            item.menu = nil
        } else { toggle() }
    }
    @objc func toggle() {
        if popover.isShown { popover.close() }
        else if let button = item.button {
            if !loaded || web.url == nil {
                let port = ProcessInfo.processInfo.environment["MONITOR_PORT"] ?? "17433"
                guard let url = URL(string: "http://127.0.0.1:\(port)/") else { return }
                web.load(URLRequest(url: url))
                loaded = true
            }
            popover.show(relativeTo: button.bounds, of: button, preferredEdge: .minY)
        }
    }
}
let app = NSApplication.shared
let delegate = Monitor()
app.delegate = delegate
app.setActivationPolicy(.accessory)
app.run()
