import SwiftUI

@main
struct WillBeDoneApp: App {
    @StateObject private var model = AppModel()
    @Environment(\.scenePhase) private var scenePhase

    var body: some Scene {
        WindowGroup {
            RootView(model: model)
                .onOpenURL { model.open($0) }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { model.checkForUpdate() }
                }
        }
    }
}

struct RootView: View {
    @ObservedObject var model: AppModel

    var body: some View {
        ZStack {
            Color("LaunchBackground").ignoresSafeArea()
            switch model.phase {
            case let .setup(error):
                SetupView(model: model, error: error)
            case .installing:
                VStack(spacing: 16) {
                    ProgressView().tint(.white)
                    Text("Downloading the app…").foregroundStyle(.secondary)
                }
            case let .failed(server, message):
                RecoveryView(model: model, server: server, message: message)
            case let .ready(server, dir):
                ShellView(server: server, buildDir: dir, model: model)
                    .id("\(server.key)/\(dir.lastPathComponent)")
                    .ignoresSafeArea()
            }
        }
        .preferredColorScheme(.dark)
    }
}

struct SetupView: View {
    @ObservedObject var model: AppModel
    let error: String?
    @State private var address = AppModel.savedServer?.origin.absoluteString ?? Server.hosted.origin.absoluteString
    @State private var invalid = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Spacer()
            Text("Will Be Done").font(.largeTitle.bold())
            Text("Connect to will-be-done.app or to your own server.").foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 8) {
                Text("Server address").font(.subheadline.weight(.medium))
                TextField("https://app.will-be-done.app", text: $address)
                    .textContentType(.URL)
                    .keyboardType(.URL)
                    .textInputAutocapitalization(.never)
                    .autocorrectionDisabled()
                    .submitLabel(.go)
                    .onSubmit(connect)
                    .padding(12)
                    .background(Color.white.opacity(0.08), in: RoundedRectangle(cornerRadius: 10))
                if let message = invalid ? "Enter an http:// or https:// address." : error {
                    Text(message).font(.footnote).foregroundStyle(.red)
                }
            }
            Button(action: connect) {
                Text("Connect").frame(maxWidth: .infinity).padding(.vertical, 6)
            }
            .buttonStyle(.borderedProminent)
            Button("Use will-be-done.app") {
                address = Server.hosted.origin.absoluteString
                connect()
            }
            .frame(maxWidth: .infinity)
            Spacer()
            Spacer()
        }
        .padding(24)
        .frame(maxWidth: 480)
    }

    private func connect() {
        guard let server = Server.parse(address) else {
            invalid = true
            return
        }
        invalid = false
        Task { await model.connect(to: server) }
    }
}

struct RecoveryView: View {
    @ObservedObject var model: AppModel
    let server: Server
    let message: String

    var body: some View {
        VStack(spacing: 16) {
            Text("Couldn't open Will Be Done").font(.title2.bold())
            Text(message).multilineTextAlignment(.center).foregroundStyle(.secondary)
            Text(server.origin.absoluteString).font(.footnote).foregroundStyle(.tertiary)
            Button("Try again") { model.retry() }.buttonStyle(.borderedProminent)
            Button("Change server") { model.changeServer() }
        }
        .padding(24)
        .frame(maxWidth: 480)
    }
}
