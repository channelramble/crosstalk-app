// swift-tools-version: 6.0
import PackageDescription

let package = Package(
    name: "CrosstalkKit",
    platforms: [.macOS(.v15), .iOS(.v18)],
    products: [.library(name: "CrosstalkKit", targets: ["CrosstalkKit"])],
    targets: [
        .target(name: "CrosstalkKit", path: "Kit"),
        .testTarget(name: "CrosstalkKitTests", dependencies: ["CrosstalkKit"], path: "Tests")
    ]
)
