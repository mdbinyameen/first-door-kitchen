import CoreLocation

/// Where the buyer is, rounded on the phone so the server never gets the exact place.
@MainActor enum Here {
    struct Problem: LocalizedError { let errorDescription: String? }
    private static let manager = CLLocationManager()

    private static var undecided: Bool { manager.authorizationStatus == .notDetermined }

    static func find() async throws -> Point {
        if undecided { manager.requestWhenInUseAuthorization() }
        return try await withThrowingTaskGroup(of: Point.self) { group in
            group.addTask {
                for try await update in CLLocationUpdate.liveUpdates() {
                    if update.authorizationDenied || update.authorizationDeniedGlobally || update.authorizationRestricted {
                        throw Problem(errorDescription: "Location is off for First Door. Enter a postcode, or turn location on in Settings.")
                    }
                    if let place = update.location { return rounded(place.coordinate.latitude, place.coordinate.longitude) }
                }
                throw CancellationError()
            }
            group.addTask {
                // The wait starts once the person has answered the permission question.
                while await undecided { try await Task.sleep(for: .milliseconds(300)) }
                try await Task.sleep(for: .seconds(15))
                throw Problem(errorDescription: "Your phone couldn't find where you are. Enter a postcode instead.")
            }
            defer { group.cancelAll() }
            return try await group.next()!
        }
    }

    /// Two decimals is about 1 km.
    nonisolated static func rounded(_ lat: Double, _ lng: Double) -> Point { Point(lat: (lat * 100).rounded() / 100, lng: (lng * 100).rounded() / 100) }
}
