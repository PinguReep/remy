import SwiftUI
import UIKit

// Les couleurs de l'app (Design.swift, direction « Atelier ») pour les
// extensions : widgets et feuille de partage n'embarquent pas le design de
// l'app. Mêmes valeurs ; à garder en accord avec Palette.

extension Color {
    /// Une couleur qui suit le thème (clair / sombre) de l'iPhone.
    static func teinte(clair: UInt32, sombre: UInt32) -> Color {
        Color(uiColor: UIColor { trait in
            let v = trait.userInterfaceStyle == .dark ? sombre : clair
            return UIColor(red: CGFloat((v >> 16) & 0xFF) / 255,
                           green: CGFloat((v >> 8) & 0xFF) / 255,
                           blue: CGFloat(v & 0xFF) / 255,
                           alpha: 1)
        })
    }
}

enum Teinte {
    static let fond = Color.teinte(clair: 0xF6F1E8, sombre: 0x0E1013)
    static let surface = Color.teinte(clair: 0xFFFDF9, sombre: 0x171A1F)
    static let fond2 = Color.teinte(clair: 0xEDE6D9, sombre: 0x21252C)
    static let fond3 = Color.teinte(clair: 0xE2D9C9, sombre: 0x2B3039)
    static let encre = Color.teinte(clair: 0x1D1915, sombre: 0xF2EDE4)
    static let encre2 = Color.teinte(clair: 0x554D43, sombre: 0xB8B1A6)
    static let filet = Color.teinte(clair: 0xE5DDD0, sombre: 0x2A2F38)
    static let signal = Color.teinte(clair: 0xEC521E, sombre: 0xFF6B38)
    static let surSignal = Color.teinte(clair: 0xFFFDF9, sombre: 0x0E1013)
    static let danger = Color.teinte(clair: 0xB83220, sombre: 0xFF886B)
}
