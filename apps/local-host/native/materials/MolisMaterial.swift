import Foundation
import AppKit
import PDFKit
import Vision
import ImageIO

private struct MaterialLine: Codable { let text: String; let confidence: Double }
private struct MaterialPage: Codable {
    let number: Int
    let text: String
    let method: String
    let confidence: Double?
    var lines: [MaterialLine]? = nil
}
private struct MaterialIssue: Codable {
    let code: String
    let page: Int?
    let limit: Int?
    init(_ code: String, page: Int? = nil, limit: Int? = nil) {
        self.code = code
        self.page = page
        self.limit = limit
    }
}
private struct MaterialCoverage: Codable {
    let status: String
    let processed_pages: Int
    let total_pages: Int
    let issues: [String]
    let issue_codes: [MaterialIssue]
}
private struct MaterialOutput: Codable {
    let text: String
    let pages: [MaterialPage]
    let coverage: MaterialCoverage
    let extractor: String
}
private enum MaterialError: Error { case failure(String, String) }

private func emit<T: Encodable>(_ value: T) throws {
    let encoder = JSONEncoder(); encoder.outputFormatting = [.sortedKeys]
    FileHandle.standardOutput.write(try encoder.encode(value)); FileHandle.standardOutput.write(Data([10]))
}
private func checkFile(_ path: String) throws -> URL {
    let url = URL(fileURLWithPath: path)
    let values = try url.resourceValues(forKeys: [.isRegularFileKey, .isSymbolicLinkKey, .fileSizeKey])
    guard values.isRegularFile == true, values.isSymbolicLink != true else { throw MaterialError.failure("invalid_file", "Material must be a regular file") }
    guard let size = values.fileSize, size > 0, size <= 32 * 1024 * 1024 else { throw MaterialError.failure("file_too_large", "File size must be between 1 byte and 32 MiB") }
    return url
}
private func recognitionLanguage(_ tag: String, supported: [String]) -> String? {
    let wanted = Locale.Language(identifier: tag)
    return supported.first { $0.caseInsensitiveCompare(tag) == .orderedSame }
        ?? supported.first {
            let available = Locale.Language(identifier: $0)
            return available.languageCode == wanted.languageCode && available.script == wanted.script
        }
}
private func recognize(_ image: CGImage, languages: [String]?, preferred: String?) throws -> (String, Double?, [MaterialLine]) {
    guard image.width > 0, image.height > 0, image.width <= 20000, image.height <= 20000, image.width * image.height <= 50_000_000 else { throw MaterialError.failure("image_too_large", "Image dimensions exceed the safe extraction limit") }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate; request.usesLanguageCorrection = true
    let supported = try request.supportedRecognitionLanguages()
    if let languages {
        request.recognitionLanguages = try languages.map {
            guard let match = recognitionLanguage($0, supported: supported) else {
                throw MaterialError.failure("unsupported_language", "Selected OCR language is not supported on this device")
            }
            return match
        }
    } else {
        let wanted = [preferred].compactMap { $0 } + Locale.preferredLanguages
        let ordered = wanted.compactMap { recognitionLanguage($0, supported: supported) } + supported
        var seen = Set<String>()
        request.recognitionLanguages = ordered.filter { seen.insert($0).inserted }
    }
    request.automaticallyDetectsLanguage = request.recognitionLanguages.count > 1
    try VNImageRequestHandler(cgImage: image, options: [:]).perform([request])
    let observations = (request.results ?? []).sorted { left, right in
        if abs(left.boundingBox.midY - right.boundingBox.midY) > 0.012 { return left.boundingBox.midY > right.boundingBox.midY }
        return left.boundingBox.minX < right.boundingBox.minX
    }
    var candidates = observations.map { $0.topCandidates(1).first }
    func containsKana(_ text: String) -> Bool {
        text.range(of: #"[\p{Hiragana}\p{Katakana}]"#, options: .regularExpression) != nil
    }
    // R8 third-party fallback: Vision can assign an entire mixed line to Latin, including its kana, even at full confidence.
    // A Japanese reading may repair that line only if it agrees on the Latin words and reads kana in the same place.
    func latinWords(_ text: String) -> [Substring] {
        text.split { !($0.isASCII && $0.isLetter) }
    }
    let hasPossibleMixedLine = candidates.compactMap { $0?.string }.contains { !containsKana($0) && !latinWords($0).isEmpty }
    if request.automaticallyDetectsLanguage, request.recognitionLanguages.contains("ja-JP"),
       hasPossibleMixedLine {
        let japanese = VNRecognizeTextRequest()
        japanese.recognitionLevel = .accurate
        japanese.recognitionLanguages = ["ja-JP"]
        // Keep the primary reading if the supplementary request is unavailable.
        let alternate = VNImageRequestHandler(cgImage: image, options: [:])
        let matches = (try? alternate.perform([japanese])) == nil ? [] : (japanese.results ?? [])
        for line in matches {
            guard let reading = line.topCandidates(1).first, containsKana(reading.string) else { continue }
            let center = CGPoint(x: line.boundingBox.midX, y: line.boundingBox.midY)
            guard let index = observations.firstIndex(where: { $0.boundingBox.contains(center) }),
                  let prior = candidates[index], !containsKana(prior.string), reading.confidence >= prior.confidence else { continue }
            let words = latinWords(reading.string)
            let original = latinWords(prior.string)
            // A misread leading glyph can appear as punctuation and one stray letter (e.g. "*T").
            // All other Latin words must survive, in order, including repeated words.
            let strayPrefix = prior.string.first?.isPunctuation == true && original.first?.count == 1
            if !words.isEmpty && (words == original || strayPrefix && words.elementsEqual(original.dropFirst())) {
                candidates[index] = reading
            }
        }
    }
    let readings = candidates.compactMap { $0 }
    let lines = readings.map { MaterialLine(text: $0.string.trimmingCharacters(in: .whitespacesAndNewlines), confidence: Double($0.confidence)) }.filter { !$0.text.isEmpty }
    let text = lines.map(\.text).joined(separator: "\n")
    let confidence = readings.isEmpty ? nil : readings.reduce(0.0) { $0 + Double($1.confidence) } / Double(readings.count)
    return (text, confidence, lines)
}
private func extractImage(_ url: URL, languages: [String]?, preferred: String?) throws -> MaterialOutput {
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let properties = CGImageSourceCopyPropertiesAtIndex(source, 0, nil) as? [CFString: Any],
          let width = properties[kCGImagePropertyPixelWidth] as? Int,
          let height = properties[kCGImagePropertyPixelHeight] as? Int,
          width > 0, height > 0, width <= 20000, height <= 20000, width * height <= 50_000_000,
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil)
    else { throw MaterialError.failure("invalid_image", "Could not read image or image dimensions exceed the limit") }
    let (text, confidence, lines) = try recognize(image, languages: languages, preferred: preferred)
    let multiple = CGImageSourceGetCount(source) > 1
    var issueCodes: [MaterialIssue] = multiple ? [MaterialIssue("first_frame_only")] : []
    if text.isEmpty { issueCodes.append(MaterialIssue("no_readable_text")) }
    return MaterialOutput(
        text: text,
        pages: [MaterialPage(number: 1, text: text, method: "vision-ocr", confidence: confidence, lines: lines)],
        coverage: MaterialCoverage(
            status: text.isEmpty ? "insufficient" : multiple ? "partial" : "sufficient",
            processed_pages: 1,
            total_pages: CGImageSourceGetCount(source),
            issues: [],
            issue_codes: issueCodes
        ),
        extractor: "macos-vision"
    )
}
private func extractPDF(_ url: URL, languages: [String]?, preferred: String?) throws -> MaterialOutput {
    guard let document = PDFDocument(url: url) else { throw MaterialError.failure("invalid_pdf", "Could not read PDF") }
    guard !document.isLocked else { throw MaterialError.failure("locked_pdf", "PDF is password-protected; unlock it before uploading") }
    guard document.pageCount > 0 else { throw MaterialError.failure("empty_pdf", "PDF has no pages") }
    let maximumPages = 100
    let maximumCharacters = 2_000_000
    var pages: [MaterialPage] = []
    var issueCodes: [MaterialIssue] = []
    var languageFailure: MaterialError?
    var characterCount = 0
    if document.pageCount > maximumPages { issueCodes.append(MaterialIssue("pdf_page_limit", limit: maximumPages)) }
    for index in 0..<min(document.pageCount, maximumPages) {
        guard let page = document.page(at: index) else {
            issueCodes.append(MaterialIssue("pdf_page_unreadable", page: index + 1))
            continue
        }
        var text = (page.string ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        var method = "pdf-text"
        var confidence: Double? = nil
        if text.isEmpty {
            let thumbnail = page.thumbnail(of: NSSize(width: 2000, height: 2000), for: .mediaBox)
            if let image = thumbnail.cgImage(forProposedRect: nil, context: nil, hints: nil) {
                do {
                    let result = try recognize(image, languages: languages, preferred: preferred)
                    text = result.0
                    confidence = result.1
                    method = "vision-ocr"
                    if text.isEmpty { issueCodes.append(MaterialIssue("pdf_page_empty", page: index + 1)) }
                } catch MaterialError.failure("unsupported_language", let message) {
                    languageFailure = MaterialError.failure("unsupported_language", message)
                    issueCodes.append(MaterialIssue("unsupported_language", page: index + 1))
                } catch {
                    issueCodes.append(MaterialIssue("pdf_page_ocr_failed", page: index + 1))
                }
            } else {
                issueCodes.append(MaterialIssue("pdf_page_render_failed", page: index + 1))
            }
        }
        let count = characterCount + text.count
        if count > maximumCharacters || (count == maximumCharacters && index + 1 < document.pageCount) {
            text = String(text.prefix(maximumCharacters - characterCount))
            issueCodes.append(MaterialIssue("character_limit", limit: maximumCharacters))
        }
        pages.append(MaterialPage(number: index + 1, text: text, method: method, confidence: confidence))
        characterCount += text.count
        if characterCount >= maximumCharacters { break }
    }
    let text = pages.filter { !$0.text.isEmpty }.map(\.text).joined(separator: "\n\n")
    if text.isEmpty, let languageFailure { throw languageFailure }
    return MaterialOutput(
        text: text,
        pages: pages,
        coverage: MaterialCoverage(
            status: text.isEmpty ? "insufficient" : issueCodes.isEmpty ? "sufficient" : "partial",
            processed_pages: pages.count,
            total_pages: document.pageCount,
            issues: [],
            issue_codes: issueCodes
        ),
        extractor: "macos-pdfkit-vision"
    )
}
@main struct MolisMaterialMain {
    static func main() async {
        do {
            let arguments = Array(CommandLine.arguments.dropFirst())
            if arguments == ["capabilities"] { try emit(["extractor": "molis-material", "pdf": "available", "image_ocr": "available"]); return }
            if arguments == ["languages"] {
                let request = VNRecognizeTextRequest()
                request.recognitionLevel = .accurate
                try emit(request.supportedRecognitionLanguages())
                return
            }
            guard (arguments.count == 2 || (arguments.count == 4 && ["--languages", "--prefer-language"].contains(arguments[2]))), arguments[0] == "extract" else { throw MaterialError.failure("invalid_arguments", "Usage: molis-material extract <file> [--languages list | --prefer-language tag], languages or capabilities") }
            let languages = arguments.count == 4 && arguments[2] == "--languages" ? arguments[3].split(separator: ",", omittingEmptySubsequences: false).map(String.init) : nil
            let preferred = arguments.count == 4 && arguments[2] == "--prefer-language" ? arguments[3] : nil
            if languages?.contains("") == true { throw MaterialError.failure("invalid_arguments", "Invalid recognition languages") }
            let url = try checkFile(arguments[1])
            let output = url.pathExtension.lowercased() == "pdf" ? try extractPDF(url, languages: languages, preferred: preferred) : try extractImage(url, languages: languages, preferred: preferred)
            try emit(output)
        } catch {
            let code: String
            let message: String
            if case let MaterialError.failure(c, m) = error {
                code = c
                message = m
            } else {
                code = "extraction_failed"
                message = "Material extraction failed: \(error.localizedDescription)"
            }
            try? emit(["error": code, "message": message])
            exit(1)
        }
    }
}
