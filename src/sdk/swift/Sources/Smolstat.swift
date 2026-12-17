import Foundation

/// Sends screens, events and people from an Apple app to a smolstat server.
/// No dependencies; every call returns at once and never throws, since
/// analytics must never break the app.
///
///     let smolstat = Smolstat(host: URL(string: "https://stats.example.com")!, site: "acme")
///     smolstat.screen("Settings")
///     smolstat.track("signup", ["plan": "pro", "seats": 3])
///     smolstat.identify(user.id, traits: ["email": user.email])
///     smolstat.reset()
///
/// A random install id, kept in `UserDefaults`, tells devices apart. The server
/// only stores a hash of it that changes every day, as it does for browsers.
public final class Smolstat: @unchecked Sendable {
  private let endpoint: URL
  private let site: String
  private let defaults: UserDefaults
  private let session: URLSession
  private let installId: String
  private let lock = NSLock()
  // Guarded by `lock`.
  private var screenPath = "/"

  private static let installKey = "smolstat.install"
  private static let userKey = "smolstat.user"

  /// - Parameters:
  ///   - host: Where smolstat runs, such as `https://stats.example.com`.
  ///   - site: The site id you created in the dashboard.
  public init(host: URL, site: String, defaults: UserDefaults = .standard, session: URLSession = .shared) {
    self.endpoint = host.appendingPathComponent("api/event")
    self.site = site
    self.defaults = defaults
    self.session = session
    if let saved = defaults.string(forKey: Self.installKey) {
      self.installId = saved
    } else {
      let fresh = UUID().uuidString.replacingOccurrences(of: "-", with: "").lowercased()
      defaults.set(fresh, forKey: Self.installKey)
      self.installId = fresh
    }
  }

  /// A pageview for an app: the screen counts as the page `/<name>`, and later
  /// events happen on it.
  public func screen(_ name: String) {
    let path = "/" + name.drop(while: { $0 == "/" })
    lock.withLock { screenPath = path }
    send("pageview", props: nil, userId: nil)
  }

  /// A custom event, such as `track("signup", ["plan": "pro"])`.
  public func track(_ name: String, _ props: [String: any SmolstatValue] = [:]) {
    send(name, props: props, userId: nil)
  }

  /// Ties later events to a person and saves their traits, merged into earlier
  /// ones. The id is remembered across launches until `reset()`.
  public func identify(_ userId: String, traits: [String: any SmolstatValue] = [:]) {
    defaults.set(userId, forKey: Self.userKey)
    send("$identify", props: traits, userId: userId)
  }

  /// Forgets the identified person, such as on sign-out.
  public func reset() {
    defaults.removeObject(forKey: Self.userKey)
  }

  private func send(_ name: String, props: [String: any SmolstatValue]?, userId: String?) {
    var body: [String: Any] = [
      "s": site,
      "n": name,
      "u": lock.withLock { screenPath },
      "v": installId,
      "o": Platform.current.os,
      "d": Platform.current.device
    ]
    if let props, !props.isEmpty { body["p"] = props.mapValues(\.jsonValue) }
    if let user = userId ?? defaults.string(forKey: Self.userKey) { body["i"] = user }
    if let language = Locale.preferredLanguages.first { body["l"] = String(language.prefix(35)) }
    guard let data = try? JSONSerialization.data(withJSONObject: body) else { return }

    var request = URLRequest(url: endpoint)
    request.httpMethod = "POST"
    request.httpBody = data
    request.setValue("text/plain", forHTTPHeaderField: "Content-Type")
    session.dataTask(with: request).resume()
  }
}

/// What an event's properties and a person's traits can hold: strings,
/// numbers and booleans.
public protocol SmolstatValue: Sendable {
  var jsonValue: Any { get }
}

extension String: SmolstatValue { public var jsonValue: Any { self } }
extension Bool: SmolstatValue { public var jsonValue: Any { self } }
extension Int: SmolstatValue { public var jsonValue: Any { self } }
// JSON has no NaN or infinity.
extension Double: SmolstatValue { public var jsonValue: Any { isFinite ? self : 0 } }
extension Float: SmolstatValue { public var jsonValue: Any { Double(isFinite ? self : 0) } }

/// The OS and kind of device, in the names the dashboard uses.
struct Platform: Sendable {
  let os: String
  let device: String

  static let current: Platform = {
    #if targetEnvironment(macCatalyst)
      return Platform(os: "macOS", device: "Desktop")
    #elseif os(iOS)
      // An iPhone or iPad app running on an Apple silicon Mac.
      if ProcessInfo.processInfo.isiOSAppOnMac { return Platform(os: "macOS", device: "Desktop") }
      // The model, such as "iPad13,4", without UIKit's main-actor UIDevice.
      let model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? machine()
      return Platform(os: "iOS", device: model.hasPrefix("iPad") ? "Tablet" : "Mobile")
    #elseif os(macOS)
      return Platform(os: "macOS", device: "Desktop")
    #elseif os(visionOS)
      return Platform(os: "visionOS", device: "Desktop")
    #elseif os(tvOS)
      return Platform(os: "tvOS", device: "Desktop")
    #elseif os(watchOS)
      return Platform(os: "watchOS", device: "Mobile")
    #else
      return Platform(os: "Other", device: "Desktop")
    #endif
  }()

  private static func machine() -> String {
    var info = utsname()
    uname(&info)
    return withUnsafeBytes(of: &info.machine) { bytes in
      String(decoding: bytes.prefix(while: { $0 != 0 }), as: UTF8.self)
    }
  }
}
