import AVFoundation

// The phone is Robin's ear and mouth: what the laptop plays arrives as a stream, and what is said here goes back.
// Both run in one engine, so the phone can take Robin's own sound out of the microphone.
final class Sound: NSObject, URLSessionDataDelegate {
    private let pair: Pair, host: String
    private let queue = DispatchQueue(label: "robin.sound")
    private var engine: AVAudioEngine?, player: AVAudioPlayerNode?
    private var session: URLSession!
    private var stream: URLSessionDataTask?
    private var running = false, hearing = true, tapped = false
    private var rest = Data(), waiting = Data()
    private var sending = false
    private var ahead = 0
    private let format = AVAudioFormat(standardFormatWithSampleRate: 44100, channels: 2)!
    var problem: ((String) -> Void)?

    init(_ pair: Pair, _ host: String) {
        (self.pair, self.host) = (pair, host)
        super.init()
        let setup = URLSessionConfiguration.ephemeral
        setup.timeoutIntervalForRequest = 86400; setup.timeoutIntervalForResource = 604800
        let calls = OperationQueue(); calls.underlyingQueue = queue; calls.maxConcurrentOperationCount = 1
        session = URLSession(configuration: setup, delegate: self, delegateQueue: calls)
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(changed), name: .AVAudioEngineConfigurationChange, object: nil)
        center.addObserver(self, selector: #selector(interrupted(_:)), name: AVAudioSession.interruptionNotification, object: nil)
    }

    func start() {
        AVAudioSession.sharedInstance().requestRecordPermission { allowed in
            self.queue.async {
                guard !self.running else { return }
                self.running = true
                if !allowed { self.hearing = false; self.tell("Allow the microphone for Robin in the iPhone settings.") }
                self.open(); self.listen()
            }
        }
    }
    func stop() {
        queue.async {
            self.running = false
            self.stream?.cancel(); self.stream = nil
            self.shut()
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        }
    }
    func end() { stop(); queue.async { self.session.invalidateAndCancel() }; NotificationCenter.default.removeObserver(self) }
    func hear(_ on: Bool) { queue.async { self.hearing = on; if !on { self.waiting = Data() } } }

    private func tell(_ text: String) { DispatchQueue.main.async { self.problem?(text) } }

    private func open() {
        shut()
        let audio = AVAudioSession.sharedInstance()
        do {
            try audio.setCategory(.playAndRecord, mode: .default, options: [.defaultToSpeaker, .allowBluetooth, .allowBluetoothA2DP])
            try audio.setPreferredIOBufferDuration(0.02)
            try audio.setActive(true)
            let engine = AVAudioEngine(), player = AVAudioPlayerNode()
            let input = engine.inputNode
            if audio.recordPermission == .granted {
                try? input.setVoiceProcessingEnabled(true)
                if #available(iOS 17.0, *) {
                    input.voiceProcessingOtherAudioDuckingConfiguration = .init(enableAdvancedDucking: false, duckingLevel: .min)
                }
            }
            engine.attach(player)
            engine.connect(player, to: engine.mainMixerNode, format: format)
            if audio.recordPermission == .granted { tap(input) }
            engine.prepare(); try engine.start(); player.play()
            (self.engine, self.player, self.ahead) = (engine, player, 0)
        } catch {
            shut(); tell("The sound of the iPhone did not start. Close Robin and open it again.")
        }
    }
    private func shut() {
        if tapped { engine?.inputNode.removeTap(onBus: 0); tapped = false }
        player?.stop(); engine?.stop(); engine = nil; player = nil
        rest = Data(); waiting = Data(); ahead = 0
    }

    private func tap(_ input: AVAudioInputNode) {
        let whole = input.outputFormat(forBus: 0)
        // With echo removal on there can be several channels; the first one is the clean voice.
        guard whole.sampleRate > 0, let one = AVAudioFormat(commonFormat: .pcmFormatFloat32, sampleRate: whole.sampleRate, channels: 1, interleaved: false),
              let to = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16000, channels: 1, interleaved: true),
              let converter = AVAudioConverter(from: one, to: to) else { return }
        input.installTap(onBus: 0, bufferSize: 2048, format: whole) { [weak self] buffer, _ in
            guard let self, let from = buffer.floatChannelData,
                  let mono = AVAudioPCMBuffer(pcmFormat: one, frameCapacity: buffer.frameLength),
                  let out = AVAudioPCMBuffer(pcmFormat: to, frameCapacity: AVAudioFrameCount(Double(buffer.frameLength) * 16000 / whole.sampleRate) + 32) else { return }
            mono.frameLength = buffer.frameLength
            memcpy(mono.floatChannelData![0], from[0], Int(buffer.frameLength) * 4)
            var given = false
            converter.convert(to: out, error: nil) { _, status in
                if given { status.pointee = .noDataNow; return nil }
                given = true; status.pointee = .haveData; return mono
            }
            guard out.frameLength > 0, let samples = out.int16ChannelData else { return }
            let data = Data(bytes: samples[0], count: Int(out.frameLength) * 2)
            self.queue.async {
                guard self.running, self.hearing else { return }
                self.waiting.append(data)
                // A network that stood still for three seconds loses the oldest words, not the newest.
                if self.waiting.count > 96000 { self.waiting.removeFirst(self.waiting.count - 96000) }
                self.send()
            }
        }
        tapped = true
    }
    // One piece after the other, so the words arrive in order.
    private func send() {
        guard !sending, waiting.count >= 3200, var request = pair.request(host, "/mic") else { return }
        let part = waiting; waiting = Data(); sending = true
        request.httpMethod = "POST"
        session.uploadTask(with: request, from: part) { _, _, _ in
            self.queue.async { self.sending = false; if self.running { self.send() } }
        }.resume()
    }

    private func listen() {
        guard running, var request = pair.request(host, "/sound") else { return }
        request.timeoutInterval = 86400
        rest = Data()
        stream = session.dataTask(with: request); stream?.resume()
    }
    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        guard dataTask === stream, let player, engine?.isRunning == true else { return }
        rest.append(data)
        let frames = rest.count / 4
        guard frames >= 441 else { return }
        // After a pause a short cushion comes first. More than a second and a quarter behind is thrown away.
        if ahead > 55125 { rest.removeFirst(frames * 4); return }
        if ahead == 0, let calm = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: 11025) {
            calm.frameLength = 11025
            for c in 0..<2 { memset(calm.floatChannelData![c], 0, 11025 * 4) }
            play(calm, player)
        }
        guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(frames)) else { return }
        buffer.frameLength = AVAudioFrameCount(frames)
        let left = buffer.floatChannelData![0], right = buffer.floatChannelData![1]
        rest.withUnsafeBytes { raw in
            for i in 0..<frames {
                left[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 4, as: Int16.self))) / 32768
                right[i] = Float(Int16(littleEndian: raw.loadUnaligned(fromByteOffset: i * 4 + 2, as: Int16.self))) / 32768
            }
        }
        rest = Data(rest.dropFirst(frames * 4))
        play(buffer, player)
    }
    private func play(_ buffer: AVAudioPCMBuffer, _ player: AVAudioPlayerNode) {
        let count = Int(buffer.frameLength)
        ahead += count
        player.scheduleBuffer(buffer) { [weak self, weak player] in
            self?.queue.async { if let self, self.player === player { self.ahead = max(0, self.ahead - count) } }
        }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard task === stream else { return }
        stream = nil
        queue.asyncAfter(deadline: .now() + 1) { if self.running, self.stream == nil { self.listen() } }
    }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if let credential = pair.trusts(challenge) { completionHandler(.useCredential, credential) }
        else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }

    // Headphones came or went, or a call ended.
    @objc private func changed(_ note: Notification) {
        queue.async { if self.running, let engine = self.engine, note.object as? AVAudioEngine === engine, !engine.isRunning { self.open() } }
    }
    @objc private func interrupted(_ note: Notification) {
        guard let raw = note.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt, AVAudioSession.InterruptionType(rawValue: raw) == .ended else { return }
        queue.async { if self.running { self.open() } }
    }
}
