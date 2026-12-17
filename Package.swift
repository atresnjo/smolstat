// swift-tools-version: 6.0
// The Swift SDK, for iOS, macOS and the other Apple platforms. It sits at the
// repository root because Swift Package Manager installs packages from there:
//
//   .package(url: "https://github.com/atresnjo/smolstat", from: "<version>")
//
// The code is in src/sdk/swift.
import PackageDescription

let package = Package(
  name: "Smolstat",
  platforms: [.iOS(.v15), .macOS(.v12), .tvOS(.v15), .watchOS(.v8), .visionOS(.v1)],
  products: [.library(name: "Smolstat", targets: ["Smolstat"])],
  targets: [
    .target(name: "Smolstat", path: "src/sdk/swift/Sources"),
    .testTarget(name: "SmolstatTests", dependencies: ["Smolstat"], path: "src/sdk/swift/Tests")
  ]
)
