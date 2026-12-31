import CoreImage
import CoreImage.CIFilterBuiltins
import PhotosUI
import SwiftUI
import Vision

/// Improves light, colour and background on the phone. It never redraws the food, so buyers see what was really cooked.
nonisolated enum PhotoPolish {
    struct Versions: Sendable { var plain: Data, better: Data }
    private static let context = CIContext()

    @concurrent static func versions(of data: Data) async throws -> Versions {
        let unreadable = ApiError(message: "That photo couldn't be read. Try another one.")
        let options: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true, kCGImageSourceCreateThumbnailWithTransform: true, kCGImageSourceThumbnailMaxPixelSize: 1280]
        guard let source = CGImageSourceCreateWithData(data as CFData, nil), let image = CGImageSourceCreateThumbnailAtIndex(source, 0, options as CFDictionary) else { throw unreadable }
        let plain = CIImage(cgImage: image)
        guard let first = jpeg(plain), let second = jpeg(await better(plain, image)) else { throw unreadable }
        return Versions(plain: first, better: second)
    }

    private static func better(_ plain: CIImage, _ image: CGImage) async -> CIImage {
        var result = plain
        for filter in plain.autoAdjustmentFilters(options: [.redEye: false]) {
            filter.setValue(result, forKey: kCIInputImageKey)
            result = filter.outputImage ?? result
        }
        // Without a clear subject the background stays as it is.
        guard let found = try? await GenerateForegroundInstanceMaskRequest().perform(on: image),
              let mask = try? found.generateScaledMask(for: found.allInstances, scaledToImageFrom: ImageRequestHandler(image)) else { return result }
        let blend = CIFilter.blendWithMask()
        blend.inputImage = result
        blend.backgroundImage = result.clampedToExtent().applyingGaussianBlur(sigma: 9).cropped(to: plain.extent)
        blend.maskImage = CIImage(cvPixelBuffer: mask).applyingGaussianBlur(sigma: 2)
        return blend.outputImage?.cropped(to: plain.extent) ?? result
    }

    private static func jpeg(_ image: CIImage) -> Data? {
        context.jpegRepresentation(of: image, colorSpace: CGColorSpace(name: CGColorSpace.sRGB)!, options: [kCGImageDestinationLossyCompressionQuality as CIImageRepresentationOption: 0.8])
    }
}

/// A food photo, or a picture of the food type until the seller adds one.
struct FoodPicture: View {
    let url: URL?
    var type: String?
    var body: some View {
        Color.step.overlay {
            if let url { AsyncImage(url: url) { $0.resizable().scaledToFill() } placeholder: { Color.clear } }
            else { GeometryReader { space in
                Text(FoodType(rawValue: type ?? "")?.emoji ?? "🍽️").font(.system(size: min(space.size.width, space.size.height) * 0.5)).frame(maxWidth: .infinity, maxHeight: .infinity)
            } }
        }
        .clipShape(.rect(cornerRadius: 12))
        .accessibilityHidden(true)
    }
}

struct PhotoField: View {
    let title: String, current: URL?
    @Binding var jpeg: Data?
    /// Off for bills, where a softened background would spoil the text.
    var polish = true
    @State private var picked: PhotosPickerItem?
    @State private var versions: PhotoPolish.Versions?
    @State private var improve = true
    @State private var working = false
    @State private var camera = false
    @State private var problem: String?

    var body: some View {
        Section {
            if let shown = jpeg.flatMap(UIImage.init(data:)) {
                Color.clear.frame(height: 220).overlay { Image(uiImage: shown).resizable().scaledToFill() }.clipped().listRowInsets(EdgeInsets()).accessibilityLabel("Your photo")
                if polish { Toggle("Improve light and background", isOn: $improve) }
            } else if let current { FoodPicture(url: current).frame(height: 220).listRowInsets(EdgeInsets()) }
            if working { HStack { ProgressView(); Text(polish ? "Improving your photo" : "Getting your photo ready") } }
            if UIImagePickerController.isSourceTypeAvailable(.camera) { Button("Take a photo", systemImage: "camera") { camera = true } }
            PhotosPicker(selection: $picked, matching: .images) { Label("Choose a photo", systemImage: "photo") }
        } header: { Text(title) } footer: { if polish, jpeg != nil { Text("Only the light, colour and background change. The food stays as you cooked it.") } }
        .onChange(of: improve) { jpeg = improve ? versions?.better : versions?.plain }
        .onChange(of: picked) { _, item in
            guard let item else { return }
            Task { do { if let data = try await item.loadTransferable(type: Data.self) { await use(data) } } catch { problem = error.localizedDescription } }
        }
        .fullScreenCover(isPresented: $camera) { CameraView { data in camera = false; if let data { Task { await use(data) } } }.ignoresSafeArea() }
        .failure($problem)
    }
    private func use(_ data: Data) async {
        working = true
        defer { working = false }
        do {
            let made = try await PhotoPolish.versions(of: data)
            versions = made
            jpeg = polish && improve ? made.better : made.plain
        } catch { problem = error.localizedDescription }
    }
}

private struct CameraView: UIViewControllerRepresentable {
    let done: (Data?) -> Void
    func makeCoordinator() -> Coordinator { Coordinator(done: done) }
    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }
    func updateUIViewController(_ picker: UIImagePickerController, context: Context) {}
    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let done: (Data?) -> Void
        init(done: @escaping (Data?) -> Void) { self.done = done }
        func imagePickerController(_ picker: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]) {
            done((info[.originalImage] as? UIImage)?.jpegData(compressionQuality: 0.95))
        }
        func imagePickerControllerDidCancel(_ picker: UIImagePickerController) { done(nil) }
    }
}
