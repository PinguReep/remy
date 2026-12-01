import SwiftUI
import UIKit
import RemyCore

// Direction A « Atelier » enrichie : papier parchemin chaleureux et encre en
// clair, obsidienne veloutée en sombre, coins continus concentriques, couleurs
// sémantiques par domaine de vie distinctes de l'urgence, Dynamic Type complet.

extension Color {
    /// Une couleur qui suit le thème (clair / sombre) de l'iPhone.
    init(clair: UInt32, sombre: UInt32) {
        self.init(uiColor: UIColor { trait in
            let v = trait.userInterfaceStyle == .dark ? sombre : clair
            return UIColor(
                red: CGFloat((v >> 16) & 0xFF) / 255,
                green: CGFloat((v >> 8) & 0xFF) / 255,
                blue: CGFloat(v & 0xFF) / 255,
                alpha: 1
            )
        })
    }
}

enum Palette {
    static let fond = Color(clair: 0xF6F1E8, sombre: 0x0E1013)
    /// Les cartes, posées sur le fond (papier crème en clair, ardoise obsidienne en sombre).
    static let surface = Color(clair: 0xFFFDF9, sombre: 0x171A1F)
    static let fond2 = Color(clair: 0xEDE6D9, sombre: 0x21252C)
    static let fond3 = Color(clair: 0xE2D9C9, sombre: 0x2B3039)
    static let encre = Color(clair: 0x1D1915, sombre: 0xF2EDE4)
    static let encre2 = Color(clair: 0x554D43, sombre: 0xB8B1A6)
    /// Texte secondaire encore lisible au soleil (contraste ≥ 4,5:1 sur le fond).
    static let encre3 = Color(clair: 0x6D6559, sombre: 0x90897E)
    static let filet = Color(clair: 0xE5DDD0, sombre: 0x2A2F38)
    /// L'orange vermillon de la marque : des aplats et des repères, jamais du petit texte.
    static let signal = Color(clair: 0xEC521E, sombre: 0xFF6B38)
    static let surSignal = Color(clair: 0xFFFDF9, sombre: 0x0E1013)
    static let danger = Color(clair: 0xB83220, sombre: 0xFF886B)
    static let attention = Color(clair: 0xB56E14, sombre: 0xF0B254)
    static let calme = Color(clair: 0x357450, sombre: 0x7EC299)
    /// L'ombre des cartes : chaude en clair, profonde en sombre.
    static let ombre = Color(clair: 0x4A3824, sombre: 0x000000).opacity(0.09)

    /// Couleurs sémantiques par domaine de vie, toutes distinctes du signal d'urgence.
    static func domaine(_ d: DomaineVie) -> Color {
        switch d {
        case .travail: return Color(clair: 0x2F5D8A, sombre: 0x7BA9D8)
        case .terrain: return Color(clair: 0x9C6526, sombre: 0xE2AE68)
        case .musique: return Color(clair: 0x6E458A, sombre: 0xBE96DE)
        case .perso:   return Color(clair: 0x3C7654, sombre: 0x82C09B)
        case .bonheur: return Color(clair: 0x26757E, sombre: 0x72C4CC)
        }
    }

    static func etatPlan(_ etat: String?) -> Color {
        switch etat {
        case "casse": return danger
        case "juste": return attention
        default: return calme
        }
    }

    /// Une couleur par projet, stable d'un lancement à l'autre (même nom, même
    /// couleur). L'urgence se dit par une forme, jamais par ces couleurs.
    static func projet(_ nom: String?) -> Color {
        guard let nom, !nom.isEmpty else { return encre3 }
        let plie = nom.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased()
        if plie.contains("musique") || plie.contains("studio") || plie.contains("son") { return domaine(.musique) }
        if plie.contains("boutique") || plie.contains("travail") || plie.contains("pro") { return domaine(.travail) }
        if plie.contains("voyage") || plie.contains("bonheur") || plie.contains("sport") { return domaine(.bonheur) }
        let teintes: [Color] = [
            domaine(.travail), domaine(.musique), domaine(.terrain),
            domaine(.perso), domaine(.bonheur), Color(clair: 0x5B7882, sombre: 0x9AB5BC),
        ]
        var h: UInt32 = 2_166_136_261
        for o in nom.lowercased().utf8 { h = (h ^ UInt32(o)) &* 16_777_619 }
        h ^= h >> 16
        h = h &* 0x7FEB_352D
        h ^= h >> 15
        return teintes[Int(h % UInt32(teintes.count))]
    }
}

enum Police {
    private static func styleTexte(_ taille: CGFloat) -> Font.TextStyle {
        switch taille {
        case 28...: return .largeTitle
        case 22..<28: return .title2
        case 19..<22: return .title3
        case 16..<19: return .body
        case 14..<16: return .subheadline
        case 12..<14: return .footnote
        default: return .caption
        }
    }

    /// New York, le serif d'Apple : titres et voix de Rémy, avec Dynamic Type plafonné.
    static func titre(_ taille: CGFloat, _ graisse: Font.Weight = .semibold, italique: Bool = false) -> Font {
        let suivie = min(UIFontMetrics(forTextStyle: .title2).scaledValue(for: taille), taille * 1.9)
        let f = Font.system(size: suivie, weight: graisse, design: .serif)
        return italique ? f.italic() : f
    }

    /// Inter, dans ses graisses embarquées, adaptée à Dynamic Type.
    static func texte(_ taille: CGFloat, _ graisse: Font.Weight = .regular) -> Font {
        let nom: String
        switch graisse {
        case .heavy, .black: nom = "Inter-ExtraBold"
        case .bold: nom = "Inter-Bold"
        case .semibold: nom = "Inter-SemiBold"
        case .medium: nom = "Inter-Medium"
        default: nom = "Inter-Regular"
        }
        return .custom(nom, size: taille, relativeTo: styleTexte(taille))
    }

    /// JetBrains Mono : heures et chiffres tabulaires, adaptée à Dynamic Type.
    static func mono(_ taille: CGFloat, _ graisse: Font.Weight = .regular) -> Font {
        let nom: String
        switch graisse {
        case .semibold, .bold, .heavy, .black: nom = "JetBrainsMono-SemiBold"
        case .medium: nom = "JetBrainsMono-Medium"
        default: nom = "JetBrainsMono-Regular"
        }
        return .custom(nom, size: taille, relativeTo: styleTexte(taille)).monospacedDigit()
    }
}

// MARK: - Éléments

/// Titre de section : mono, capitales, espacé. Réservé aux titres de section.
struct Etiquette: View {
    let texte: String
    var couleur: Color = Palette.encre2
    var taille: CGFloat = 12
    var graisse: Font.Weight = .medium

    init(_ texte: String, couleur: Color = Palette.encre2, taille: CGFloat = 12, graisse: Font.Weight = .medium) {
        self.texte = texte
        self.couleur = couleur
        self.taille = taille
        self.graisse = graisse
    }

    var body: some View {
        Text(texte.uppercased(with: Locale(identifier: "fr_FR")))
            .font(Police.mono(taille, graisse))
            .tracking(taille * 0.07)
            .foregroundStyle(couleur)
            .monospacedDigit()
            .accessibilityAddTraits(.isHeader)
    }
}

/// Filet horizontal : fin (séparation) ou épais (rupture de section).
struct Filet: View {
    var epais = false
    var couleur: Color? = nil

    var body: some View {
        Rectangle()
            .fill(couleur ?? (epais ? Palette.encre : Palette.filet))
            .frame(height: epais ? 3 : 1)
    }
}

/// Le repère orange de la marque, à coins continus doux.
struct CarreSignal: View {
    var taille: CGFloat = 8
    var body: some View {
        RoundedRectangle(cornerRadius: max(2.5, taille * 0.32), style: .continuous)
            .fill(Palette.signal)
            .frame(width: taille, height: taille)
    }
}

struct Wordmark: View {
    var taille: CGFloat = 22
    var body: some View {
        HStack(alignment: .lastTextBaseline, spacing: taille * 0.22) {
            Text("RÉMY")
                .font(Police.texte(taille, .heavy))
                .tracking(-taille * 0.04)
                .foregroundStyle(Palette.encre)
            CarreSignal(taille: taille * 0.34)
        }
    }
}

/// Petite pastille d'état (« En cours », « En retard »).
struct Pastille: View {
    let texte: String
    var alerte = false
    var body: some View {
        Text(texte)
            .font(Police.texte(12, .semibold))
            .foregroundStyle(alerte ? Palette.danger : Palette.surSignal)
            .padding(.horizontal, 8)
            .padding(.vertical, 2)
            .background(alerte ? Color.clear : Palette.signal, in: Capsule())
            .overlay(Capsule().stroke(alerte ? Palette.danger : Palette.signal, lineWidth: 1))
            .fixedSize()
    }
}

// MARK: - Boutons

enum GenreBouton { case principal, discret, danger }

/// Bouton : angles doux, encre pleine (principal) ou papier (discret).
struct BoutonBrut: ButtonStyle {
    var genre: GenreBouton = .discret
    var pleineLargeur = false
    @Environment(\.isEnabled) private var actif

    func makeBody(configuration: Configuration) -> some View {
        let appuye = configuration.isPressed
        let (fond, texte, bord): (Color, Color, Color) = {
            switch (genre, appuye) {
            case (.principal, false): return (Palette.encre, Palette.fond, .clear)
            case (.principal, true): return (Palette.encre2, Palette.fond, .clear)
            case (.discret, false): return (Palette.fond2, Palette.encre, .clear)
            case (.discret, true): return (Palette.fond3, Palette.encre, .clear)
            case (.danger, false): return (.clear, Palette.danger, Palette.danger)
            case (.danger, true): return (Palette.danger.opacity(0.12), Palette.danger, Palette.danger)
            }
        }()
        return configuration.label
            .font(Police.texte(16, .semibold))
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .padding(.horizontal, 16)
            .frame(minHeight: 48)
            .frame(maxWidth: pleineLargeur ? .infinity : nil)
            .foregroundStyle(texte)
            .background(fond, in: RoundedRectangle(cornerRadius: 13, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 13, style: .continuous).stroke(bord, lineWidth: 1.5))
            .scaleEffect(appuye ? 0.98 : 1)
            .animation(.spring(response: 0.22, dampingFraction: 0.8), value: appuye)
            .opacity(actif ? 1 : 0.4)
            .contentShape(Rectangle())
    }
}

/// Lien d'action discret : « Demander à Rémy › ».
struct LienTexte: View {
    let titre: String
    var couleur: Color = Palette.encre
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 4) {
                Text(titre)
                Text("›")
            }
            .font(Police.texte(15, .semibold))
            .foregroundStyle(couleur)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Bouton en texte seul (« Réessayer », « Annuler ») : la zone de 44 pt est
/// DANS le bouton, sinon seul le texte réagit au doigt.
struct BoutonTexte: View {
    let titre: String
    var couleur: Color = Palette.encre
    let action: () -> Void

    init(_ titre: String, couleur: Color = Palette.encre, action: @escaping () -> Void) {
        self.titre = titre
        self.couleur = couleur
        self.action = action
    }

    var body: some View {
        Button(action: action) {
            Text(titre)
                .font(Police.texte(15, .semibold))
                .foregroundStyle(couleur)
                .padding(.horizontal, 8)
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// Bouton d'en-tête : icône ET texte (pas d'icône mystère).
struct BoutonEnTete: View {
    let titre: String
    let symbole: String
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: symbole).font(.system(size: 16, weight: .medium))
                Text(titre).font(Police.texte(15, .semibold))
            }
            .foregroundStyle(Palette.encre)
            .padding(.horizontal, 10)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
}

/// La case d'une tâche : 20 pt dessinés, 44 pt touchables. `nom` : ce que
/// VoiceOver annonce (« Terminer « Relire le contrat » »), sinon N fois le
/// même bouton dans une liste.
struct CaseACocher: View {
    var cochee = false
    var enCours = false
    var nom: String? = nil
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            ZStack {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .strokeBorder(Palette.encre2, lineWidth: 1.5)
                    .background(cochee ? Palette.encre : Color.clear, in: RoundedRectangle(cornerRadius: 6, style: .continuous))
                    .frame(width: 22, height: 22)
                if cochee {
                    Image(systemName: "checkmark").font(.system(size: 12, weight: .bold)).foregroundStyle(Palette.fond)
                }
            }
            .frame(width: 44, height: 44)
            .contentShape(Rectangle())
            .opacity(enCours ? 0.4 : 1)
        }
        .buttonStyle(.plain)
        .disabled(enCours)
        .accessibilityLabel(libelle)
    }

    private var libelle: String {
        guard let nom else { return cochee ? "Fait" : "Marquer comme fait" }
        return cochee ? "« \(nom) » : fait" : "Terminer « \(nom) »"
    }
}

// MARK: - Sections

/// Une section de l'écran : titre en capitales, contenu dessous.
struct Partie<Contenu: View>: View {
    let titre: String
    var couleur: Color = Palette.encre
    @ViewBuilder let contenu: () -> Contenu

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Etiquette(titre, couleur: couleur, graisse: .semibold)
            contenu()
        }
        .padding(.horizontal, 18)
        .padding(.top, 22)
        .padding(.bottom, 24)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .top) { Filet() }
    }
}

/// Squelette de chargement : un aplat qui pulse, pas un dégradé qui brille.
struct Squelette: View {
    var largeurs: [CGFloat] = [0.9, 0.65, 0.8]
    @State private var pulse = false
    @Environment(\.accessibilityReduceMotion) private var reduire

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(Array(largeurs.enumerated()), id: \.offset) { _, l in
                GeometryReader { g in
                    Capsule().fill(Palette.fond3).frame(width: g.size.width * l, height: 12)
                }
                .frame(height: 12)
            }
        }
        .opacity(pulse ? 1 : 0.45)
        .onAppear {
            guard !reduire else { pulse = true; return }
            withAnimation(.easeInOut(duration: 0.9).repeatForever(autoreverses: true)) { pulse = true }
        }
        .accessibilityLabel("Chargement")
    }
}

/// Texte d'état vide ou d'erreur, avec l'action qui débloque.
struct Vide: View {
    let texte: String
    var titreAction: String? = nil
    var action: (() -> Void)? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(texte).font(Police.texte(15)).foregroundStyle(Palette.encre2).fixedSize(horizontal: false, vertical: true)
            if let titreAction, let action {
                Button(titreAction, action: action).buttonStyle(BoutonBrut())
            }
        }
    }
}

// MARK: - Badges de domaine & d'état du plan

struct BadgeDomaine: View {
    let domaine: DomaineVie
    var compact = false

    var body: some View {
        let c = Palette.domaine(domaine)
        HStack(spacing: compact ? 4 : 6) {
            Image(systemName: domaine.symbole)
                .font(.system(size: compact ? 10 : 11, weight: .semibold))
            Text(domaine.titre)
                .font(Police.texte(compact ? 11 : 12, .semibold))
                .lineLimit(1)
        }
        .foregroundStyle(c)
        .padding(.horizontal, compact ? 7 : 9)
        .padding(.vertical, compact ? 3 : 4)
        .background(c.opacity(0.13), in: Capsule())
        .overlay(Capsule().strokeBorder(c.opacity(0.28), lineWidth: 1))
    }
}

struct BadgeEtatPlan: View {
    var etat: String?
    var epingle = false
    var morceau: (Int, Int)? = nil

    var body: some View {
        HStack(spacing: 5) {
            if epingle {
                HStack(spacing: 3) {
                    Image(systemName: "pin.fill").font(.system(size: 9, weight: .bold))
                    Text("Épinglée").font(Police.texte(11, .semibold))
                }
                .foregroundStyle(Palette.encre)
                .padding(.horizontal, 7)
                .padding(.vertical, 3)
                .background(Palette.fond2, in: Capsule())
            }
            if let m = morceau, m.1 > 1 {
                Text("\(m.0)/\(m.1)")
                    .font(Police.mono(10, .semibold))
                    .foregroundStyle(Palette.encre2)
                    .padding(.horizontal, 6)
                    .padding(.vertical, 2)
                    .background(Palette.fond2, in: Capsule())
            }
            if etat == "casse" {
                Risque(texte: "Échéance menacée")
            } else if etat == "juste" {
                HStack(spacing: 3) {
                    Image(systemName: "clock.badge.exclamationmark").font(.system(size: 10, weight: .semibold))
                    Text("Passe juste").font(Police.texte(11, .semibold))
                }
                .foregroundStyle(Palette.attention)
            }
        }
    }
}

// MARK: - Retour haptique

enum Haptique {
    static func leger() { UIImpactFeedbackGenerator(style: .light).impactOccurred() }
    static func moyen() { UIImpactFeedbackGenerator(style: .medium).impactOccurred() }
    static func selection() { UISelectionFeedbackGenerator().selectionChanged() }
    static func avertissement() { UINotificationFeedbackGenerator().notificationOccurred(.warning) }
    static func succes() { UINotificationFeedbackGenerator().notificationOccurred(.success) }
    static func erreur() { UINotificationFeedbackGenerator().notificationOccurred(.error) }
}
