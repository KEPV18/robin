import SwiftUI
import WebKit
import AVFoundation
import CryptoKit
import Security

// What the pairing code carries. It stays in the phone's Keychain.
struct Pair: Codable, Equatable {
    var hosts: [String]
    let port: Int
    let key: String
    let print: String

    init?(_ text: String) {
        guard let parts = URLComponents(string: text), parts.scheme == "robin", parts.host == "pair" else { return nil }
        func value(_ name: String) -> String? { parts.queryItems?.first { $0.name == name }?.value }
        guard let h = value("h"), let p = value("p").flatMap(Int.init), let k = value("k"), k.count >= 40,
              let f = value("f"), f.count >= 40 else { return nil }
        hosts = h.split(separator: ",").map(String.init)
        (port, key, print) = (p, k, f)
    }

    private static let place: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrAccount as String: "robin-laptop"]
    static func load() -> Pair? {
        var found: CFTypeRef?
        let query = place.merging([kSecReturnData as String: true]) { $1 }
        guard SecItemCopyMatching(query as CFDictionary, &found) == errSecSuccess, let data = found as? Data else { return nil }
        return try? JSONDecoder().decode(Pair.self, from: data)
    }
    func save() {
        guard let data = try? JSONEncoder().encode(self) else { return }
        Pair.forget()
        SecItemAdd(Pair.place.merging([kSecValueData as String: data,
            kSecAttrAccessible as String: kSecAttrAccessibleWhenUnlockedThisDeviceOnly]) { $1 } as CFDictionary, nil)
    }
    static func forget() { SecItemDelete(place as CFDictionary) }

    // The laptop signs its own certificate, so exactly that one is accepted and nothing else.
    func trusts(_ challenge: URLAuthenticationChallenge) -> URLCredential? {
        guard challenge.protectionSpace.authenticationMethod == NSURLAuthenticationMethodServerTrust,
              let trust = challenge.protectionSpace.serverTrust,
              let chain = SecTrustCopyCertificateChain(trust) as? [SecCertificate], let first = chain.first else { return nil }
        let seen = Data(SHA256.hash(data: SecCertificateCopyData(first) as Data)).base64EncodedString()
            .replacingOccurrences(of: "+", with: "-").replacingOccurrences(of: "/", with: "_").replacingOccurrences(of: "=", with: "")
        return seen == print ? URLCredential(trust: trust) : nil
    }
    func request(_ host: String, _ path: String) -> URLRequest? {
        guard let url = URL(string: "https://\(host):\(port)\(path)") else { return nil }
        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalAndRemoteCacheData, timeoutInterval: 5)
        request.setValue("Bearer " + key, forHTTPHeaderField: "Authorization")
        return request
    }
}

final class Finder: NSObject, URLSessionDelegate {
    let pair: Pair
    init(_ pair: Pair) { self.pair = pair }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if let credential = pair.trusts(challenge) { completionHandler(.useCredential, credential) }
        else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
    // Every known address at once; the first that answers as Robin wins.
    func find() async -> (host: String?, refused: Bool) {
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        defer { session.invalidateAndCancel() }
        return await withTaskGroup(of: (String, Int).self) { group in
            for host in pair.hosts {
                guard let request = pair.request(host, "/hello") else { continue }
                group.addTask {
                    let answer = try? await session.data(for: request)
                    return (host, (answer?.1 as? HTTPURLResponse)?.statusCode ?? 0)
                }
            }
            var refused = false
            for await (host, status) in group {
                if status == 200 { group.cancelAll(); return (host, false) }
                if status == 401 { refused = true }
            }
            return (nil, refused)
        }
    }
}

@MainActor final class Model: ObservableObject {
    enum Stage: Equatable { case pairing, searching, missing, refused, live(String) }
    @Published var stage: Stage = .searching
    @Published var pair: Pair? = Pair.load()
    private var search = 0

    func accept(_ text: String) -> Bool {
        guard let new = Pair(text) else { return false }
        new.save(); pair = new; look(); return true
    }
    func look() {
        guard let pair else { stage = .pairing; return }
        stage = .searching; search += 1
        let mine = search
        Task {
            let found = await Finder(pair).find()
            guard mine == search else { return }
            stage = found.host.map { .live($0) } ?? (found.refused ? .refused : .missing)
        }
    }
    func hosts(_ list: [String]) {
        guard var pair, !list.isEmpty else { return }
        // Addresses that worked before stay known, for the day the laptop comes back to them.
        var all = list
        for old in pair.hosts where !all.contains(old) { all.append(old) }
        pair.hosts = Array(all.prefix(8))
        if pair != self.pair { pair.save(); self.pair = pair }
    }
    func again() { Pair.forget(); pair = nil; search += 1; stage = .pairing }
}

// Records only while the talk button is held. 16 kHz, one channel, the way Robin listens.
final class Microphone {
    private var engine: AVAudioEngine?
    private var sound = Data()
    private let lock = NSLock()
    private var wanted = false

    func start(_ failed: @escaping (String) -> Void) {
        wanted = true
        AVAudioSession.sharedInstance().requestRecordPermission { allowed in
            DispatchQueue.main.async {
                guard allowed else { return failed("Allow the microphone for Robin in the iPhone settings.") }
                guard self.wanted else { return }
                do { try self.open() } catch { self.close(); failed("The microphone did not start.") }
            }
        }
    }
    private func open() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth])
        try session.setActive(true)
        let engine = AVAudioEngine(), input = engine.inputNode, from = input.outputFormat(forBus: 0)
        guard from.sampleRate > 0, let to = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: from, to: to) else { throw CocoaError(.featureUnsupported) }
        lock.lock(); sound = Data(); lock.unlock()
        input.installTap(onBus: 0, bufferSize: 4096, format: from) { [weak self] buffer, _ in
            guard let self, let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * 16000 / from.sampleRate) + 32) else { return }
            var given = false
            converter.convert(to: out, error: nil) { _, status in
                if given { status.pointee = .noDataNow; return nil }
                given = true; status.pointee = .haveData; return buffer
            }
            guard out.frameLength > 0, let samples = out.int16ChannelData else { return }
            self.lock.lock()
            // One minute at most.
            if self.sound.count < 1_900_000 { self.sound.append(Data(bytes: samples[0], count: Int(out.frameLength) * 2)) }
            self.lock.unlock()
        }
        engine.prepare(); try engine.start()
        self.engine = engine
    }
    private func close() {
        engine?.inputNode.removeTap(onBus: 0); engine?.stop(); engine = nil
        Microphone.speaker()
    }
    func stop() -> Data {
        wanted = false; close()
        lock.lock(); defer { lock.unlock() }
        let all = sound; sound = Data(); return all
    }
    // Robin is heard from the loudspeaker, also with the ring switch on silent.
    static func speaker() {
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try? AVAudioSession.sharedInstance().setActive(true)
    }
}

struct Screen: UIViewRepresentable {
    let pair: Pair, host: String, model: Model, active: Bool
    func makeCoordinator() -> Coordinator { Coordinator(pair, host, model) }
    func makeUIView(context: Context) -> WKWebView {
        let setup = WKWebViewConfiguration()
        setup.websiteDataStore = .nonPersistent()
        setup.allowsInlineMediaPlayback = true
        setup.mediaTypesRequiringUserActionForPlayback = []
        setup.userContentController.addUserScript(WKUserScript(source: "window.robinKey='\(pair.key.filter { $0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" })'",
            injectionTime: .atDocumentStart, forMainFrameOnly: true))
        setup.userContentController.add(Weak(context.coordinator), name: "robin")
        let web = WKWebView(frame: .zero, configuration: setup)
        web.navigationDelegate = context.coordinator
        web.isOpaque = false; web.backgroundColor = .black
        web.scrollView.isScrollEnabled = false; web.scrollView.bounces = false
        web.scrollView.contentInsetAdjustmentBehavior = .never
        context.coordinator.web = web
        Microphone.speaker()
        if let request = pair.request(host, "/") { web.load(request) }
        return web
    }
    func updateUIView(_ web: WKWebView, context: Context) { context.coordinator.active(active) }

    final class Weak: NSObject, WKScriptMessageHandler {
        weak var target: Coordinator?
        init(_ target: Coordinator) { self.target = target }
        func userContentController(_ c: WKUserContentController, didReceive message: WKScriptMessage) { target?.told(message) }
    }
    final class Coordinator: NSObject, WKNavigationDelegate {
        let pair: Pair, host: String, model: Model, microphone = Microphone()
        weak var web: WKWebView?
        private var shown = true
        init(_ pair: Pair, _ host: String, _ model: Model) { (self.pair, self.host, self.model) = (pair, host, model) }

        func active(_ on: Bool) {
            guard on != shown else { return }
            shown = on
            UIApplication.shared.isIdleTimerDisabled = on
            if !on { _ = microphone.stop() } else { Microphone.speaker() }
            web?.evaluateJavaScript("window.robinAway?.(\(!on))")
        }
        @MainActor func told(_ message: WKScriptMessage) {
            guard message.frameInfo.isMainFrame, message.frameInfo.securityOrigin.host == host,
                  let body = message.body as? [String: Any], let what = body["do"] as? String else { return }
            switch what {
            case "hosts": model.hosts((body["hosts"] as? [String]) ?? [])
            case "search": model.look()
            case "lost": model.stage = .refused
            case "mic":
                if body["on"] as? Bool == true {
                    microphone.start { problem in self.web?.evaluateJavaScript("window.robinHeard('', '\(problem)')") }
                } else {
                    web?.evaluateJavaScript("window.robinHeard('\(microphone.stop().base64EncodedString())')")
                }
            default: break
            }
        }
        func webView(_ webView: WKWebView, didReceive challenge: URLAuthenticationChallenge,
                     completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
            if let credential = pair.trusts(challenge) { completionHandler(.useCredential, credential) }
            else { completionHandler(.cancelAuthenticationChallenge, nil) }
        }
        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
            decisionHandler(action.request.url?.host == host ? .allow : .cancel)
        }
        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) { Task { @MainActor in model.stage = .missing } }
        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { Task { @MainActor in model.look() } }
    }
}

struct Scanner: UIViewControllerRepresentable {
    let found: (String) -> Bool
    func makeUIViewController(context: Context) -> Camera { let camera = Camera(); camera.found = found; return camera }
    func updateUIViewController(_ camera: Camera, context: Context) {}

    final class Camera: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
        var found: ((String) -> Bool)?
        private let session = AVCaptureSession()
        private var picture: AVCaptureVideoPreviewLayer?
        override func viewDidLoad() {
            super.viewDidLoad()
            view.backgroundColor = .black
            AVCaptureDevice.requestAccess(for: .video) { ok in if ok { DispatchQueue.main.async { self.open() } } }
        }
        private func open() {
            guard let device = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: device), session.canAddInput(input) else { return }
            session.addInput(input)
            let output = AVCaptureMetadataOutput()
            guard session.canAddOutput(output) else { return }
            session.addOutput(output)
            output.setMetadataObjectsDelegate(self, queue: .main); output.metadataObjectTypes = [.qr]
            let layer = AVCaptureVideoPreviewLayer(session: session)
            layer.videoGravity = .resizeAspectFill; layer.frame = view.bounds
            view.layer.addSublayer(layer); picture = layer
            let session = self.session
            DispatchQueue.global(qos: .userInitiated).async { session.startRunning() }
        }
        override func viewDidLayoutSubviews() {
            super.viewDidLayoutSubviews(); picture?.frame = view.bounds
            if let link = picture?.connection, link.isVideoOrientationSupported, let scene = view.window?.windowScene {
                switch scene.interfaceOrientation {
                case .landscapeLeft: link.videoOrientation = .landscapeLeft
                case .landscapeRight: link.videoOrientation = .landscapeRight
                default: link.videoOrientation = .portrait
                }
            }
        }
        override func viewWillDisappear(_ animated: Bool) { super.viewWillDisappear(animated); let session = self.session; DispatchQueue.global().async { session.stopRunning() } }
        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard let text = (objects.first as? AVMetadataMachineReadableCodeObject)?.stringValue, found?(text) == true else { return }
            session.stopRunning()
        }
    }
}

struct Note: View {
    let title: String, text: String
    let buttons: [(String, () -> Void)]
    var body: some View {
        VStack(spacing: 14) {
            Text(title).font(.title2.weight(.semibold))
            Text(text).multilineTextAlignment(.center).foregroundStyle(.secondary)
            ForEach(buttons.indices, id: \.self) { i in
                Button(buttons[i].0, action: buttons[i].1).buttonStyle(.bordered).controlSize(.large)
            }
        }.padding(28).frame(maxWidth: 460)
    }
}

@main struct RobinApp: App {
    @StateObject private var model = Model()
    @Environment(\.scenePhase) private var phase
    var body: some Scene {
        WindowGroup {
            ZStack {
                Color(red: 0.05, green: 0.055, blue: 0.063).ignoresSafeArea()
                switch model.stage {
                case .pairing:
                    Scanner { model.accept($0) }.ignoresSafeArea()
                    VStack { Spacer(); Text("Point at the code in Robin’s settings on the laptop").padding(12).background(.ultraThinMaterial, in: Capsule()).padding(24) }
                case .searching:
                    VStack(spacing: 14) { ProgressView(); Text("Looking for your laptop…").foregroundStyle(.secondary) }
                case .missing:
                    Note(title: "Robin is not reachable", text: "The laptop must be on and awake, with Robin running, on the same Wi-Fi as this iPhone. Also allow Local Network for Robin in the iPhone settings.",
                         buttons: [("Try again", { model.look() }), ("Pair again", { model.again() })])
                case .refused:
                    Note(title: "This iPhone is not paired any more", text: "Make a new code in Robin’s settings on the laptop.", buttons: [("Scan the code", { model.again() })])
                case .live(let host):
                    if let pair = model.pair { Screen(pair: pair, host: host, model: model, active: phase != .background).ignoresSafeArea().id(host + pair.key) }
                }
            }
            .preferredColorScheme(.dark).statusBarHidden().persistentSystemOverlays(.hidden)
            .onOpenURL { _ = model.accept($0.absoluteString) }
            .onAppear { UIApplication.shared.isIdleTimerDisabled = true; model.look() }
            .onChange(of: phase) { now in if now == .active, model.stage == .missing { model.look() } }
        }
    }
}
