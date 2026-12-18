import AVFoundation
import UIKit

/// Scan a QR code to pay: the camera, full screen, reading the first QR code it sees. The text goes back to the wallet page,
/// which works out what it asks for (src/wallet/payuri.ts: Monero, Bitcoin, Litecoin, Ethereum, Solana Pay, Tron links or
/// plain addresses). Nothing is recorded or kept.
final class QRScanner: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let session = AVCaptureSession()
    private var finished = false
    var onDone: ((String?) -> Void)?

    /// Shows the scanner over the app. Calls back with the text, or nil if the person closed it or the camera isn't allowed.
    static func present(from parent: UIViewController, done: @escaping (String?) -> Void) {
        let start = {
            let scanner = QRScanner()
            scanner.onDone = done
            scanner.modalPresentationStyle = .fullScreen
            parent.present(scanner, animated: true)
        }
        switch AVCaptureDevice.authorizationStatus(for: .video) {
        case .authorized: start()
        case .notDetermined:
            AVCaptureDevice.requestAccess(for: .video) { ok in DispatchQueue.main.async { if ok { start() } else { done(nil) } } }
        default: done(nil)
        }
    }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .black
        guard let camera = AVCaptureDevice.default(for: .video), let input = try? AVCaptureDeviceInput(device: camera), session.canAddInput(input) else {
            finish(nil); return
        }
        session.addInput(input)
        let output = AVCaptureMetadataOutput()
        guard session.canAddOutput(output) else { finish(nil); return }
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]

        let preview = AVCaptureVideoPreviewLayer(session: session)
        preview.videoGravity = .resizeAspectFill
        preview.frame = view.bounds
        view.layer.addSublayer(preview)

        // A square to aim with, and a plain close button.
        let frame = UIView()
        frame.layer.borderColor = UIColor(red: 0.49, green: 0.77, blue: 1, alpha: 1).cgColor
        frame.layer.borderWidth = 3
        frame.layer.cornerRadius = 22
        frame.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(frame)
        let label = UILabel()
        label.text = "Point at a payment QR code"
        label.textColor = .white
        label.font = .systemFont(ofSize: 17, weight: .semibold)
        label.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(label)
        let close = UIButton(type: .system)
        close.setTitle("Close", for: .normal)
        close.setTitleColor(.white, for: .normal)
        close.titleLabel?.font = .systemFont(ofSize: 17, weight: .semibold)
        close.backgroundColor = UIColor(white: 0.15, alpha: 0.9)
        close.layer.cornerRadius = 22
        close.accessibilityIdentifier = "qr-close"
        close.addTarget(self, action: #selector(closeTapped), for: .touchUpInside)
        close.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(close)
        NSLayoutConstraint.activate([
            frame.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            frame.centerYAnchor.constraint(equalTo: view.centerYAnchor, constant: -30),
            frame.widthAnchor.constraint(equalTo: view.widthAnchor, multiplier: 0.68),
            frame.heightAnchor.constraint(equalTo: frame.widthAnchor),
            label.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            label.bottomAnchor.constraint(equalTo: frame.topAnchor, constant: -24),
            close.centerXAnchor.constraint(equalTo: view.centerXAnchor),
            close.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -24),
            close.widthAnchor.constraint(equalToConstant: 140),
            close.heightAnchor.constraint(equalToConstant: 48),
        ])
        DispatchQueue.global(qos: .userInitiated).async { self.session.startRunning() }
    }

    func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection) {
        guard let code = objects.compactMap({ $0 as? AVMetadataMachineReadableCodeObject }).first?.stringValue, !code.isEmpty else { return }
        UINotificationFeedbackGenerator().notificationOccurred(.success)
        finish(code)
    }

    @objc private func closeTapped() { finish(nil) }

    private func finish(_ text: String?) {
        guard !finished else { return }
        finished = true
        session.stopRunning()
        let done = onDone
        if presentingViewController != nil { dismiss(animated: true) { done?(text) } } else { done?(text) }
    }
}
