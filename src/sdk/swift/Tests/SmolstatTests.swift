import Foundation
import Testing

@testable import Smolstat

// Catches the SDK's requests instead of sending them.
final class Recorder: URLProtocol, @unchecked Sendable {
  private static let lock = NSLock()
  nonisolated(unsafe) private static var bodies: [[String: Any]] = []

  static func take() -> [[String: Any]] {
    lock.withLock {
      defer { bodies = [] }
      return bodies
    }
  }

  override class func canInit(with request: URLRequest) -> Bool { true }
  override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

  override func startLoading() {
    // URLSession hands a protocol the body as a stream.
    var data = Data()
    if let stream = request.httpBodyStream {
      stream.open()
      var buffer = [UInt8](repeating: 0, count: 4096)
      while stream.hasBytesAvailable {
        let read = stream.read(&buffer, maxLength: buffer.count)
        if read <= 0 { break }
        data.append(buffer, count: read)
      }
      stream.close()
    }
    if request.url?.path == "/api/event",
      request.value(forHTTPHeaderField: "Content-Type") == "text/plain",
      let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
    {
      Self.lock.withLock { Self.bodies.append(body) }
    }
    let response = HTTPURLResponse(url: request.url!, statusCode: 202, httpVersion: nil, headerFields: nil)!
    client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
    client?.urlProtocolDidFinishLoading(self)
  }

  override func stopLoading() {}
}

@Suite(.serialized)
struct SmolstatTests {
  let defaults: UserDefaults
  let session: URLSession

  init() {
    defaults = UserDefaults(suiteName: "smolstat-tests-\(UUID().uuidString)")!
    let configuration = URLSessionConfiguration.ephemeral
    configuration.protocolClasses = [Recorder.self]
    session = URLSession(configuration: configuration)
    _ = Recorder.take()
  }

  func client() -> Smolstat {
    Smolstat(host: URL(string: "https://stats.example.com")!, site: "acme", defaults: defaults, session: session)
  }

  // Sends are fire-and-forget; wait for them to land.
  func received(_ count: Int) async throws -> [[String: Any]] {
    var bodies: [[String: Any]] = []
    for _ in 0..<200 where bodies.count < count {
      bodies += Recorder.take()
      if bodies.count < count { try await Task.sleep(for: .milliseconds(10)) }
    }
    try #require(bodies.count == count)
    return bodies
  }

  @Test func screensAndEventsCarryTheInstallIdAndPlatform() async throws {
    let smolstat = client()
    smolstat.screen("Settings")
    try await Task.sleep(for: .milliseconds(50))
    smolstat.track("signup", ["plan": "pro", "seats": 3, "trial": true])
    let bodies = try await received(2)
    let screen = try #require(bodies.first { $0["n"] as? String == "pageview" })
    let signup = try #require(bodies.first { $0["n"] as? String == "signup" })

    #expect(screen["s"] as? String == "acme")
    #expect(screen["u"] as? String == "/Settings")
    #expect((screen["v"] as? String)?.count == 32)
    #expect(screen["o"] as? String == "macOS")
    #expect(screen["d"] as? String == "Desktop")
    #expect(screen["p"] == nil)
    // Events happen on the last screen.
    #expect(signup["u"] as? String == "/Settings")
    #expect(signup["v"] as? String == screen["v"] as? String)
    let props = try #require(signup["p"] as? [String: Any])
    #expect(props["plan"] as? String == "pro")
    #expect(props["seats"] as? Int == 3)
    #expect(props["trial"] as? Bool == true)
  }

  @Test func theInstallIdAndUserOutliveALaunch() async throws {
    client().identify("user-1", traits: ["email": "a@b.c"])
    let identify = try #require(try await received(1).first)
    #expect(identify["n"] as? String == "$identify")
    #expect(identify["i"] as? String == "user-1")
    #expect((identify["p"] as? [String: Any])?["email"] as? String == "a@b.c")

    let relaunched = client()
    relaunched.screen("Home")
    let home = try #require(try await received(1).first)
    #expect(home["i"] as? String == "user-1")
    #expect(home["v"] as? String == identify["v"] as? String)

    relaunched.reset()
    relaunched.screen("Home")
    #expect(try await received(1).first?["i"] == nil)
  }
}
