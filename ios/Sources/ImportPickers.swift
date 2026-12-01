import PhotosUI
import UIKit
import UniformTypeIdentifiers

@MainActor
final class ImportPickers: NSObject, UIDocumentPickerDelegate, PHPickerViewControllerDelegate,
                           UIImagePickerControllerDelegate, UINavigationControllerDelegate, UIAdaptivePresentationControllerDelegate {
    private unowned let host: UIViewController
    private var result: CheckedContinuation<[URL], Error>?
    private var directory: URL?

    init(host: UIViewController) { self.host = host }

    private func pick(_ controller: UIViewController, into directory: URL? = nil) async throws -> [URL] {
        guard result == nil, host.presentedViewController == nil else { throw fail("请先完成当前选择") }
        self.directory = directory
        return try await withCheckedThrowingContinuation { continuation in
            result = continuation
            controller.presentationController?.delegate = self
            host.present(controller, animated: true)
        }
    }

    private func finish(_ value: Result<[URL], Error>) {
        let pending = result
        result = nil
        directory = nil
        pending?.resume(with: value)
    }

    func documents(_ types: [UTType], multiple: Bool) async throws -> [URL] {
        let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: !types.contains(.folder))
        picker.delegate = self
        picker.allowsMultipleSelection = multiple
        return try await pick(picker)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        finish(.success(urls))
    }
    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) { finish(.success([])) }
    func presentationControllerDidDismiss(_ presentationController: UIPresentationController) { finish(.success([])) }

    func photos(into directory: URL) async throws -> [URL] {
        var config = PHPickerConfiguration()
        config.filter = .images
        config.selectionLimit = 0
        config.selection = .ordered
        let picker = PHPickerViewController(configuration: config)
        picker.delegate = self
        return try await pick(picker, into: directory)
    }

    func picker(_ picker: PHPickerViewController, didFinishPicking results: [PHPickerResult]) {
        picker.dismiss(animated: true)
        guard let directory else { return }
        Task {
            do {
                var files = [URL]()
                for (index, item) in results.enumerated() {
                    let provider = item.itemProvider
                    guard let type = provider.registeredContentTypes.first(where: { $0.conforms(to: .image) })
                    else { throw fail("无法读取照片格式") }
                    // Copy within the callback. Photos may remove its temporary URL immediately afterwards.
                    let file: URL = try await withCheckedThrowingContinuation { continuation in
                        provider.loadFileRepresentation(forTypeIdentifier: type.identifier) { url, error in
                            do {
                                if let error { throw error }
                                guard let url else { throw fail("无法从相册读取照片") }
                                let ext = (type.preferredFilenameExtension ?? url.pathExtension).lowercased()
                                let base = directory.appendingPathComponent("照片-\(index + 1)")
                                if DeckFiles.materials.contains(ext) {
                                    let target = base.appendingPathExtension(ext)
                                    try FileManager.default.copyItem(at: url, to: target)
                                    continuation.resume(returning: target)
                                } else {
                                    let target = base.appendingPathExtension("jpg")
                                    try DeckFiles.jpeg(url, maxPixels: 4096).write(to: target)
                                    continuation.resume(returning: target)
                                }
                            } catch { continuation.resume(throwing: error) }
                        }
                    }
                    files.append(file)
                }
                finish(.success(files))
            } catch { finish(.failure(error)) }
        }
    }

    func camera(into directory: URL) async throws -> [URL] {
        guard UIImagePickerController.isSourceTypeAvailable(.camera) else { throw fail("此设备没有可用的相机") }
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = self
        return try await pick(picker, into: directory)
    }
    func imagePickerControllerDidCancel(_ picker: UIImagePickerController) {
        picker.dismiss(animated: true)
        finish(.success([]))
    }
    func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
        picker.dismiss(animated: true)
        do {
            guard let directory, let bytes = (info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.94)
            else { throw fail("未能读取拍摄的照片") }
            let url = directory.appendingPathComponent("教材照片.jpg")
            try bytes.write(to: url)
            finish(.success([url]))
        } catch { finish(.failure(error)) }
    }
}
