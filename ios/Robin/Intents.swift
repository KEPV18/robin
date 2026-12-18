import AppIntents
import Foundation

// Siri, the Action button, the Shortcuts app and its share sheet: a request reaches Robin on the laptop without
// opening the app, and the answer comes back as words. The connection is the paired one: the key and the
// laptop's own certificate from the pairing code, nothing else.
final class Sender: NSObject, URLSessionDelegate {
    let pair: Pair
    init(_ pair: Pair) { self.pair = pair }
    func urlSession(_ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
                    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void) {
        if let credential = pair.trusts(challenge) { completionHandler(.useCredential, credential) }
        else { completionHandler(.cancelAuthenticationChallenge, nil) }
    }
    struct Answer: Decodable { let done: Bool; let said: String }
    func ask(_ text: String) async -> Answer? {
        var hosts = pair.hosts
        if let last = pair.last, let at = hosts.firstIndex(of: last) { hosts.remove(at: at); hosts.insert(last, at: 0) }
        guard let host = await Finder(Pair(copy: pair, hosts: hosts)).find().host,
              var request = pair.request(host, "/ask") else { return nil }
        request.httpMethod = "POST"
        request.timeoutInterval = 40
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.httpBody = try? JSONEncoder().encode(["text": text])
        let session = URLSession(configuration: .ephemeral, delegate: self, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        guard let (data, response) = try? await session.data(for: request),
              (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
        return try? JSONDecoder().decode(Answer.self, from: data)
    }
}

extension Pair {
    init(copy: Pair, hosts: [String]) { self = copy; self.hosts = hosts }
}

struct AskRobin: AppIntent {
    static var title: LocalizedStringResource = "Ask Robin"
    static var description = IntentDescription("Send a request to Robin on your laptop and hear the answer.")
    @Parameter(title: "Request", requestValueDialog: "What should Robin do?") var request: String

    func perform() async throws -> some IntentResult & ProvidesDialog {
        guard let pair = Pair.load() else {
            return .result(dialog: "Open Robin and pair it with your laptop first.")
        }
        guard let answer = await Sender(pair).ask(request) else {
            return .result(dialog: "Robin is not reachable. The laptop must be on, with Robin running, on the same Wi-Fi or on Tailscale.")
        }
        let said = answer.said.trimmingCharacters(in: .whitespacesAndNewlines)
        if !answer.done { return .result(dialog: "Robin is working on it. The answer will be in the app.") }
        return .result(dialog: IntentDialog(stringLiteral: said.isEmpty ? "Done." : said))
    }
}

struct RobinShortcuts: AppShortcutsProvider {
    static var appShortcuts: [AppShortcut] {
        AppShortcut(intent: AskRobin(), phrases: ["Ask \(.applicationName)", "Tell \(.applicationName)", "Hey \(.applicationName)"])
    }
}
