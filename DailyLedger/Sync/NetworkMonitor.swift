import Foundation
import Network

/// يراقب حالة الشبكة ويُطلق `onBecameOnline` لحظة عودة الاتصال.
@MainActor
@Observable
final class NetworkMonitor {
    private(set) var isOnline = false
    private(set) var isExpensive = false

    @ObservationIgnored var onBecameOnline: (@MainActor () -> Void)?
    @ObservationIgnored private let monitor = NWPathMonitor()

    init() {
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            let expensive = path.isExpensive
            Task { @MainActor in self?.update(online: online, expensive: expensive) }
        }
        monitor.start(queue: DispatchQueue(label: "ledger.network-monitor", qos: .utility))
    }

    deinit { monitor.cancel() }

    private func update(online: Bool, expensive: Bool) {
        let wasOnline = isOnline
        isOnline = online
        isExpensive = expensive
        if online && !wasOnline { onBecameOnline?() }
    }
}
