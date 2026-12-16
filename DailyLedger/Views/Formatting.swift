import Foundation

enum AppSettings {
    static let currencyKey = "settings.currencyCode"
    static var defaultCurrency: String { Locale.current.currency?.identifier ?? "SAR" }
    static let currencies = ["SAR", "AED", "KWD", "QAR", "BHD", "OMR", "EGP", "JOD", "IQD",
                             "MAD", "DZD", "TND", "LYD", "SDG", "YER", "SYP", "LBP", "USD", "EUR"]
}

extension Decimal {
    func money(_ code: String) -> String {
        formatted(.currency(code: code).precision(.fractionLength(0...2)))
    }
    var doubleValue: Double { NSDecimalNumber(decimal: self).doubleValue }
}

extension Double {
    var quantityText: String { formatted(.number.precision(.fractionLength(0...2))) }
}

extension Optional where Wrapped == Double {
    var percentText: String {
        guard let v = self else { return "—" }
        return (v >= 0 ? "▲ " : "▼ ") + abs(v).formatted(.percent.precision(.fractionLength(0...1)))
    }
}

/// تحويل ما يكتبه المستخدم إلى رقم، مع دعم الأرقام العربية (٠١٢٣) والفارسية والفاصلة العشرية العربية (٫).
enum NumberParsing {
    static func normalize(_ input: String) -> String {
        var out = ""
        for scalar in input.unicodeScalars {
            switch scalar.value {
            case 0x0660...0x0669: out.append(Character(UnicodeScalar(scalar.value - 0x0660 + 0x30)!))
            case 0x06F0...0x06F9: out.append(Character(UnicodeScalar(scalar.value - 0x06F0 + 0x30)!))
            case 0x066B, 0x2C: out.append(".")          // ٫ و ,
            case 0x066C, 0x20, 0xA0, 0x202F: continue    // فواصل الآلاف والمسافات
            default: out.unicodeScalars.append(scalar)
            }
        }
        return out
    }

    static func decimal(_ input: String) -> Decimal? {
        let s = normalize(input)
        if s.isEmpty { return 0 }
        guard s.range(of: #"^\d*\.?\d*$"#, options: .regularExpression) != nil, s != "." else { return nil }
        return Decimal(string: s, locale: Locale(identifier: "en_US_POSIX"))
    }

    static func double(_ input: String) -> Double? {
        decimal(input).map { NSDecimalNumber(decimal: $0).doubleValue }
    }
}
