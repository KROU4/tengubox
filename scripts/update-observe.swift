import AppKit
import Foundation

// Use the system replacement API, leaving the installed app in place until
// the downloaded and verified replacement is ready.
let args = CommandLine.arguments
if args[1] == "replace" {
    let installed = URL(fileURLWithPath: args[2], isDirectory: true)
    let staged = URL(fileURLWithPath: args[3], isDirectory: true)
    _ = try FileManager.default.replaceItemAt(installed, withItemAt: staged)
} else if args[1] == "observe", let pid = Int32(args[2]) {
    let app = NSRunningApplication(processIdentifier: pid)
    let windows = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements],
                                             kCGNullWindowID) as? [[String: Any]] ?? []
    let visible = windows.filter {
        ($0[kCGWindowOwnerPID as String] as? Int32) == pid &&
        ($0[kCGWindowLayer as String] as? Int) == 0
    }
    let result: [String: Any] = [
        "bundle": app?.bundleIdentifier ?? "",
        "finishedLaunching": app?.isFinishedLaunching ?? false,
        "visibleWindows": visible.count
    ]
    let data = try JSONSerialization.data(withJSONObject: result)
    print(String(decoding: data, as: UTF8.self))
} else {
    exit(2)
}
