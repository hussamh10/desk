// swift-tools-version:5.9
import PackageDescription

let package = Package(
    name: "Desk",
    platforms: [.macOS(.v14)],
    dependencies: [
        .package(url: "https://github.com/migueldeicaza/SwiftTerm.git", exact: "1.99.3"),
    ],
    targets: [
        .executableTarget(name: "Desk", dependencies: ["SwiftTerm"], path: "Sources/Desk"),
    ]
)
