import Foundation
import Observation

// MARK: - Moteur de planification Rémy, Studio Calendrier, Focus/Domino, Incubateur & Bascule
//
// Ce fichier rassemble les types, routes ClientAPI et états observables des
// nouvelles capacités de la tour (`taches-remy-v1`, `plan-gestes-v1`,
// `agenda-remy-v1`, `plan-studio-v1`, `focus-domino-v1`, `incubateur-v1`).
// Tout décodage est tolérant champ par champ : un champ manquant ou d'un autre
// format n'empêche jamais d'afficher la journée.

// MARK: - Primitives de décodage tolérant (Millis ou ISO8601)

public struct InstantSouple: Codable, Sendable, Equatable, Hashable {
    public var millis: Millis?

    public init(_ millis: Millis?) {
        self.millis = millis
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.singleValueContainer()
        if let d = try? c.decode(Double.self) {
            millis = d > 0 && d < 10_000_000_000 ? d * 1000 : d
        } else if let s = try? c.decode(String.self) {
            millis = Self.lireISO(s)
        } else {
            millis = nil
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.singleValueContainer()
        try c.encode(millis)
    }

    public var date: Date? { millis?.date }

    static func lireISO(_ texte: String) -> Millis? {
        let propre = texte.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !propre.isEmpty else { return nil }
        if let n = Double(propre) {
            return n > 0 && n < 10_000_000_000 ? n * 1000 : n
        }
        let isoFrac = ISO8601DateFormatter()
        isoFrac.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = isoFrac.date(from: propre) { return d.millis }
        let iso = ISO8601DateFormatter()
        iso.formatOptions = [.withInternetDateTime]
        if let d = iso.date(from: propre) { return d.millis }
        let local = DateFormatter()
        local.locale = Locale(identifier: "en_US_POSIX")
        local.timeZone = Format.fuseau
        for fmt in ["yyyy-MM-dd'T'HH:mm:ss", "yyyy-MM-dd'T'HH:mm", "yyyy-MM-dd"] {
            local.dateFormat = fmt
            if let d = local.date(from: propre) { return d.millis }
        }
        return nil
    }
}

/// Une tâche épinglée (priorité R0) : le serveur peut envoyer `true`, `false`,
/// ou un objet `{ debut, fin }`.
public struct EpinglePlan: Codable, Sendable, Equatable, Hashable {
    public var actif: Bool
    public var debut: Millis?
    public var fin: Millis?

    enum CodingKeys: String, CodingKey { case actif, epingle, debut, fin, scheduledStart, scheduledEnd }

    public init(actif: Bool, debut: Millis? = nil, fin: Millis? = nil) {
        self.actif = actif
        self.debut = debut
        self.fin = fin
    }

    public init(from decoder: Decoder) throws {
        if let single = try? decoder.singleValueContainer(), let b = try? single.decode(Bool.self) {
            actif = b
            debut = nil
            fin = nil
            return
        }
        if let c = try? decoder.container(keyedBy: CodingKeys.self) {
            let d = (try? c.decodeIfPresent(InstantSouple.self, forKey: .debut))?.millis
                ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .scheduledStart))?.millis
            let f = (try? c.decodeIfPresent(InstantSouple.self, forKey: .fin))?.millis
                ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .scheduledEnd))?.millis
            let b = (try? c.decodeIfPresent(Bool.self, forKey: .actif))
                ?? (try? c.decodeIfPresent(Bool.self, forKey: .epingle))
            debut = d
            fin = f
            actif = b ?? (d != nil)
            return
        }
        actif = false
        debut = nil
        fin = nil
    }

    public func encode(to encoder: Encoder) throws {
        if debut == nil && fin == nil {
            var s = encoder.singleValueContainer()
            try s.encode(actif)
        } else {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(actif, forKey: .actif)
            try c.encodeIfPresent(debut, forKey: .debut)
            try c.encodeIfPresent(fin, forKey: .fin)
        }
    }
}

/// Un morceau (`chunk`) d'une tâche découpée par le moteur de planification.
public struct MorceauPlan: Codable, Sendable, Equatable, Hashable, Identifiable {
    public var debut: Millis
    public var fin: Millis
    public var index: Int?
    public var total: Int?

    public var id: String { "\(Int(debut))-\(Int(fin))" }

    enum CodingKeys: String, CodingKey { case debut, fin, scheduledStart, scheduledEnd, start, end, index, total }

    public init(debut: Millis, fin: Millis, index: Int? = nil, total: Int? = nil) {
        self.debut = debut
        self.fin = fin
        self.index = index
        self.total = total
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        debut = (try? c.decodeIfPresent(InstantSouple.self, forKey: .scheduledStart))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .debut))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .start))?.millis
            ?? 0
        fin = (try? c.decodeIfPresent(InstantSouple.self, forKey: .scheduledEnd))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .fin))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .end))?.millis
            ?? debut
        index = try? c.decodeIfPresent(Int.self, forKey: .index)
        total = try? c.decodeIfPresent(Int.self, forKey: .total)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(debut, forKey: .scheduledStart)
        try c.encode(fin, forKey: .scheduledEnd)
        try c.encodeIfPresent(index, forKey: .index)
        try c.encodeIfPresent(total, forKey: .total)
    }
}

/// Pourquoi le moteur a placé une tâche à cet endroit (R0..R6).
public struct PourquoiPlan: Codable, Sendable, Equatable, Hashable {
    public var code: String?
    public var regle: String?
    public var texte: String?
    public var details: [String]?

    enum CodingKeys: String, CodingKey { case code, regle, texte, details }

    public init(code: String? = nil, regle: String? = nil, texte: String? = nil, details: [String]? = nil) {
        self.code = code
        self.regle = regle
        self.texte = texte
        self.details = details
    }

    public init(from decoder: Decoder) throws {
        if let s = try? decoder.singleValueContainer(), let t = try? s.decode(String.self) {
            texte = t
            code = nil
            regle = nil
            details = nil
            return
        }
        guard let c = try? decoder.container(keyedBy: CodingKeys.self) else {
            code = nil; regle = nil; texte = nil; details = nil
            return
        }
        code = try? c.decodeIfPresent(String.self, forKey: .code)
        regle = try? c.decodeIfPresent(String.self, forKey: .regle)
        texte = try? c.decodeIfPresent(String.self, forKey: .texte)
        if let liste = try? c.decodeIfPresent([String].self, forKey: .details) {
            details = liste
        } else if let dict = try? c.decodeIfPresent([String: ValeurSouple].self, forKey: .details) {
            details = dict.keys.sorted().compactMap { k in
                guard let v = dict[k]?.texte, !v.isEmpty else { return nil }
                return "\(k) : \(v)"
            }
        } else {
            details = nil
        }
    }
}

// MARK: - Domaines de vie & Horaires nommés

public enum DomaineVie: String, CaseIterable, Codable, Sendable, Identifiable {
    case travail
    case terrain
    case musique
    case perso
    case bonheur

    public var id: String { rawValue }

    public var titre: String {
        switch self {
        case .travail: return "Travail"
        case .terrain: return "Terrain"
        case .musique: return "Musique"
        case .perso: return "Perso"
        case .bonheur: return "Bonheur"
        }
    }

    public var sousTitre: String {
        switch self {
        case .travail: return "Deep Work & projets"
        case .terrain: return "Appels & déplacements"
        case .musique: return "Studio & création"
        case .perso: return "Quotidien & foyer"
        case .bonheur: return "Ce qui nourrit"
        }
    }

    public var symbole: String {
        switch self {
        case .travail: return "briefcase.fill"
        case .terrain: return "phone.fill"
        case .musique: return "music.note"
        case .perso: return "house.fill"
        case .bonheur: return "sun.max.fill"
        }
    }

    /// Déduit le domaine d'une tâche d'après son horaire nommé, son projet ou ses étiquettes.
    public static func depuis(horaire: String?, projet: String? = nil, etiquettes: [String]? = nil) -> DomaineVie {
        let sources = ([horaire, projet] + (etiquettes ?? []))
            .compactMap { $0?.folding(options: [.caseInsensitive, .diacriticInsensitive], locale: nil).lowercased() }
        for s in sources {
            if s.contains("musique") || s.contains("studio") || s.contains("son") || s.contains("mix") || s.contains("instru") {
                return .musique
            }
            if s.contains("terrain") || s.contains("appel") || s.contains("deplacement") || s.contains("voiture") || s.contains("garage") || s.contains("rdv") {
                return .terrain
            }
            if s.contains("bonheur") || s.contains("sport") || s.contains("voyage") || s.contains("amis") || s.contains("plaisir") || s.contains("porto") {
                return .bonheur
            }
            if s.contains("perso") || s.contains("quotidien") || s.contains("maison") || s.contains("courses") || s.contains("sante") || s.contains("foyer") {
                return .perso
            }
            if s.contains("travail") || s.contains("deep") || s.contains("pro") || s.contains("boutique") || s.contains("client") || s.contains("devis") {
                return .travail
            }
        }
        return .travail
    }
}

/// Nature d'une échéance dans le planificateur Rémy (`ferme`, `souple`, `aucune`).
public enum TypeEcheance: String, CaseIterable, Codable, Sendable, Identifiable {
    case ferme
    case souple
    case aucune

    public var id: String { rawValue }

    public var libelle: String {
        switch self {
        case .ferme: return "Ferme"
        case .souple: return "Souple"
        case .aucune: return "Souple sans date"
        }
    }

    public var court: String {
        switch self {
        case .ferme: return "Ferme"
        case .souple: return "Souple"
        case .aucune: return "Aucune"
        }
    }

    public var explication: String {
        switch self {
        case .ferme: return "Date butoir réelle : Rémy t'alerte avant qu'elle casse."
        case .souple: return "Repère souhaité : Rémy peut la glisser si la journée déborde."
        case .aucune: return "Placée dès qu'un bon créneau se libère."
        }
    }

    public static func depuis(_ brut: String?) -> TypeEcheance {
        switch brut?.lowercased() {
        case "ferme", "hard": return .ferme
        case "souple", "soft": return .souple
        case "aucune", "none": return .aucune
        default: return .souple
        }
    }
}

public struct HoraireNomme: Codable, Sendable, Equatable, Identifiable {
    public struct Plage: Codable, Sendable, Equatable, Hashable {
        /// Jours ISO (1 = lundi … 7 = dimanche) ou 0 = dimanche.
        public var jours: [Int]
        public var debut: String
        public var fin: String

        enum CodingKeys: String, CodingKey { case jours, days, debut, fin, start, end }

        public init(jours: [Int] = [1, 2, 3, 4, 5], debut: String = "09:00", fin: String = "18:00") {
            self.jours = jours
            self.debut = debut
            self.fin = fin
        }

        public init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            jours = (try? c.decodeIfPresent([Int].self, forKey: .jours))
                ?? (try? c.decodeIfPresent([Int].self, forKey: .days))
                ?? [1, 2, 3, 4, 5]
            debut = (try? c.decodeIfPresent(String.self, forKey: .debut))
                ?? (try? c.decodeIfPresent(String.self, forKey: .start))
                ?? "09:00"
            fin = (try? c.decodeIfPresent(String.self, forKey: .fin))
                ?? (try? c.decodeIfPresent(String.self, forKey: .end))
                ?? "18:00"
        }

        public func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(jours, forKey: .jours)
            try c.encode(debut, forKey: .debut)
            try c.encode(fin, forKey: .fin)
        }
    }

    private struct CreneauJourServeur: Codable, Equatable {
        var start: String
        var end: String

        enum CodingKeys: String, CodingKey { case start, end, debut, fin }

        init(start: String, end: String) {
            self.start = start
            self.end = end
        }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            start = (try? c.decodeIfPresent(String.self, forKey: .start))
                ?? (try? c.decodeIfPresent(String.self, forKey: .debut))
                ?? "09:00"
            end = (try? c.decodeIfPresent(String.self, forKey: .end))
                ?? (try? c.decodeIfPresent(String.self, forKey: .fin))
                ?? "18:00"
        }

        func encode(to encoder: Encoder) throws {
            var c = encoder.container(keyedBy: CodingKeys.self)
            try c.encode(start, forKey: .start)
            try c.encode(end, forKey: .end)
        }
    }

    private static let clesJoursServeur: [(Int, String)] = [
        (1, "monday"), (2, "tuesday"), (3, "wednesday"), (4, "thursday"),
        (5, "friday"), (6, "saturday"), (7, "sunday"),
    ]

    private static func numeroJour(_ cle: String) -> Int? {
        switch cle.lowercased() {
        case "monday", "lundi", "1": return 1
        case "tuesday", "mardi", "2": return 2
        case "wednesday", "mercredi", "3": return 3
        case "thursday", "jeudi", "4": return 4
        case "friday", "vendredi", "5": return 5
        case "saturday", "samedi", "6": return 6
        case "sunday", "dimanche", "0", "7": return 7
        default: return nil
        }
    }

    private static func plagesDepuisObjet(_ dict: [String: [CreneauJourServeur]]) -> [Plage] {
        struct CleHoraire: Hashable { let debut: String; let fin: String }
        var ordre: [CleHoraire] = []
        var joursParCle: [CleHoraire: Set<Int>] = [:]
        let entreesTriees = dict.compactMap { k, v -> (Int, [CreneauJourServeur])? in
            guard let num = numeroJour(k) else { return nil }
            return (num, v)
        }.sorted { $0.0 < $1.0 }

        for (jour, creneaux) in entreesTriees {
            for cr in creneaux {
                let cle = CleHoraire(debut: cr.start, fin: cr.end)
                if joursParCle[cle] == nil {
                    ordre.append(cle)
                    joursParCle[cle] = []
                }
                joursParCle[cle]?.insert(jour)
            }
        }
        return ordre.map { cle in
            Plage(jours: (joursParCle[cle] ?? []).sorted(), debut: cle.debut, fin: cle.fin)
        }
    }

    public var id: String
    public var nom: String
    public var domaine: String?
    public var plages: [Plage]
    public var parDefaut: Bool?

    enum CodingKeys: String, CodingKey {
        case id, nom, name, domaine, categorieVie, plages, slots, schedule, parDefaut, isDefault
    }

    public init(id: String, nom: String, domaine: String? = nil, plages: [Plage] = [], parDefaut: Bool? = nil) {
        self.id = id
        self.nom = nom
        self.domaine = domaine
        self.plages = plages
        self.parDefaut = parDefaut
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let brutId = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? UUID().uuidString
        id = brutId
        nom = (try? c.decodeIfPresent(String.self, forKey: .nom))
            ?? (try? c.decodeIfPresent(String.self, forKey: .name))
            ?? brutId.capitalized
        domaine = (try? c.decodeIfPresent(String.self, forKey: .domaine))
            ?? (try? c.decodeIfPresent(String.self, forKey: .categorieVie))
        if let dict = (try? c.decodeIfPresent([String: [CreneauJourServeur]].self, forKey: .plages))
            ?? (try? c.decodeIfPresent([String: [CreneauJourServeur]].self, forKey: .schedule))
            ?? (try? c.decodeIfPresent([String: [CreneauJourServeur]].self, forKey: .slots)) {
            plages = Self.plagesDepuisObjet(dict)
        } else {
            plages = (try? c.decodeIfPresent([Plage].self, forKey: .plages))
                ?? (try? c.decodeIfPresent([Plage].self, forKey: .slots))
                ?? []
        }
        parDefaut = (try? c.decodeIfPresent(Bool.self, forKey: .parDefaut))
            ?? (try? c.decodeIfPresent(Bool.self, forKey: .isDefault))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(nom, forKey: .nom)
        let cat = domaine ?? id
        try c.encode(cat, forKey: .categorieVie)
        try c.encodeIfPresent(domaine, forKey: .domaine)
        var parJour: [String: [CreneauJourServeur]] = Dictionary(
            uniqueKeysWithValues: Self.clesJoursServeur.map { ($0.1, []) }
        )
        for p in plages {
            for j in p.jours {
                let norm = j == 0 ? 7 : j
                if let cle = Self.clesJoursServeur.first(where: { $0.0 == norm })?.1 {
                    parJour[cle, default: []].append(CreneauJourServeur(start: p.debut, end: p.fin))
                }
            }
        }
        try c.encode(parJour, forKey: .plages)
        try c.encodeIfPresent(parDefaut, forKey: .parDefaut)
    }

    public var domaineVie: DomaineVie {
        DomaineVie.depuis(horaire: domaine ?? id, projet: nom)
    }

    /// Résumé lisible (« Lun–Ven · 09:00–12:30 »).
    public var resumePlages: String {
        guard let p = plages.first else { return "Toute la semaine" }
        let j = Self.libelleJours(p.jours)
        let suite = plages.count > 1 ? " +\(plages.count - 1)" : ""
        return "\(j) · \(p.debut)–\(p.fin)\(suite)"
    }

    static func libelleJours(_ jours: [Int]) -> String {
        let norm = Set(jours.map { $0 == 0 ? 7 : $0 }).sorted()
        if norm == [1, 2, 3, 4, 5] { return "Lun–Ven" }
        if norm == [6, 7] { return "Sam–Dim" }
        if norm.count >= 7 { return "Tous les jours" }
        let courts = [1: "Lun", 2: "Mar", 3: "Mer", 4: "Jeu", 5: "Ven", 6: "Sam", 7: "Dim"]
        return norm.compactMap { courts[$0] }.joined(separator: ", ")
    }

    public static let catalogueParDefaut: [HoraireNomme] = [
        HoraireNomme(id: "travail", nom: "Travail & Deep Work", domaine: "travail",
                     plages: [Plage(jours: [1, 2, 3, 4, 5], debut: "09:00", fin: "12:30"),
                              Plage(jours: [1, 2, 3, 4, 5], debut: "14:00", fin: "18:00")], parDefaut: true),
        HoraireNomme(id: "terrain", nom: "Terrain & Appels", domaine: "terrain",
                     plages: [Plage(jours: [1, 2, 3, 4, 5], debut: "10:00", fin: "18:30")]),
        HoraireNomme(id: "musique", nom: "Musique & Studio", domaine: "musique",
                     plages: [Plage(jours: [2, 4], debut: "18:30", fin: "21:30"),
                              Plage(jours: [6, 7], debut: "14:00", fin: "19:00")]),
        HoraireNomme(id: "perso", nom: "Perso & Quotidien", domaine: "perso",
                     plages: [Plage(jours: [1, 2, 3, 4, 5], debut: "18:00", fin: "21:00"),
                              Plage(jours: [6, 7], debut: "09:30", fin: "19:30")]),
        HoraireNomme(id: "bonheur", nom: "Investissements de bonheur", domaine: "bonheur",
                     plages: [Plage(jours: [3, 5], debut: "19:00", fin: "22:00"),
                              Plage(jours: [6, 7], debut: "10:00", fin: "22:00")]),
    ]
}

// MARK: - Studio Plan, Simulation Avant/Après, Passer plus tôt & Soulager ma semaine

public struct PlanStudio: Codable, Sendable, Equatable {
    public var calculeA: Millis?
    public var declencheur: String?
    public var sourceTaches: String?
    public var sourceAgenda: String?
    public var horairesNommes: [HoraireNomme]
    public var nonPlacees: [TacheResume]
    public var risques: [MenaceeTour]

    enum CodingKeys: String, CodingKey {
        case calculeA, declencheur, sourceTaches, sourceAgenda, horairesNommes, horaires, nonPlacees, risques
    }

    public init(calculeA: Millis? = nil, declencheur: String? = nil, sourceTaches: String? = nil,
                sourceAgenda: String? = nil, horairesNommes: [HoraireNomme] = [],
                nonPlacees: [TacheResume] = [], risques: [MenaceeTour] = []) {
        self.calculeA = calculeA
        self.declencheur = declencheur
        self.sourceTaches = sourceTaches
        self.sourceAgenda = sourceAgenda
        self.horairesNommes = horairesNommes
        self.nonPlacees = nonPlacees
        self.risques = risques
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var i: [String] = []
        calculeA = (try? c.decodeIfPresent(InstantSouple.self, forKey: .calculeA))?.millis
        declencheur = try? c.decodeIfPresent(String.self, forKey: .declencheur)
        sourceTaches = try? c.decodeIfPresent(String.self, forKey: .sourceTaches)
        sourceAgenda = try? c.decodeIfPresent(String.self, forKey: .sourceAgenda)
        horairesNommes = c.listeSouple(HoraireNomme.self, .horairesNommes, &i)
            ?? c.listeSouple(HoraireNomme.self, .horaires, &i)
            ?? []
        nonPlacees = c.listeSouple(TacheResume.self, .nonPlacees, &i) ?? []
        risques = c.listeSouple(MenaceeTour.self, .risques, &i) ?? []
        _ = i
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(calculeA, forKey: .calculeA)
        try c.encodeIfPresent(declencheur, forKey: .declencheur)
        try c.encodeIfPresent(sourceTaches, forKey: .sourceTaches)
        try c.encodeIfPresent(sourceAgenda, forKey: .sourceAgenda)
        try c.encode(horairesNommes, forKey: .horairesNommes)
        try c.encode(nonPlacees, forKey: .nonPlacees)
        try c.encode(risques, forKey: .risques)
    }
}

public struct DeplacementSimule: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var titre: String
    public var avantDebut: Millis?
    public var avantFin: Millis?
    public var apresDebut: Millis?
    public var apresFin: Millis?
    public var deltaMin: Int?
    public var etatPlan: String?

    enum CodingKeys: String, CodingKey {
        case id, tacheId, titre, nom, avantDebut, avantFin, apresDebut, apresFin, deltaMin, etatPlan
    }

    public init(id: String, titre: String, avantDebut: Millis? = nil, avantFin: Millis? = nil,
                apresDebut: Millis? = nil, apresFin: Millis? = nil, deltaMin: Int? = nil, etatPlan: String? = nil) {
        self.id = id
        self.titre = titre
        self.avantDebut = avantDebut
        self.avantFin = avantFin
        self.apresDebut = apresDebut
        self.apresFin = apresFin
        self.deltaMin = deltaMin
        self.etatPlan = etatPlan
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id))
            ?? (try? c.decodeIfPresent(String.self, forKey: .tacheId))
            ?? UUID().uuidString
        titre = (try? c.decodeIfPresent(String.self, forKey: .titre))
            ?? (try? c.decodeIfPresent(String.self, forKey: .nom))
            ?? "Tâche"
        avantDebut = (try? c.decodeIfPresent(InstantSouple.self, forKey: .avantDebut))?.millis
        avantFin = (try? c.decodeIfPresent(InstantSouple.self, forKey: .avantFin))?.millis
        apresDebut = (try? c.decodeIfPresent(InstantSouple.self, forKey: .apresDebut))?.millis
        apresFin = (try? c.decodeIfPresent(InstantSouple.self, forKey: .apresFin))?.millis
        deltaMin = try? c.decodeIfPresent(Int.self, forKey: .deltaMin)
        etatPlan = try? c.decodeIfPresent(String.self, forKey: .etatPlan)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(titre, forKey: .titre)
        try c.encodeIfPresent(avantDebut, forKey: .avantDebut)
        try c.encodeIfPresent(avantFin, forKey: .avantFin)
        try c.encodeIfPresent(apresDebut, forKey: .apresDebut)
        try c.encodeIfPresent(apresFin, forKey: .apresFin)
        try c.encodeIfPresent(deltaMin, forKey: .deltaMin)
        try c.encodeIfPresent(etatPlan, forKey: .etatPlan)
    }

    public var phraseMouvement: String {
        if let av = avantDebut, let ap = apresDebut {
            return "\(Format.heure(av)) → \(Format.heure(ap))"
        }
        if let ap = apresDebut { return "Placée à \(Format.heure(ap))" }
        if let d = deltaMin, d != 0 { return d > 0 ? "+\(d) min" : "\(d) min" }
        return "Déplacée"
    }
}

public struct AvantApresPlan: Codable, Sendable, Equatable {
    public var deplaces: [DeplacementSimule]
    public var risquesNouveaux: [String]
    public var tientEcheancesFermes: Bool
    public var resume: String?

    enum CodingKeys: String, CodingKey {
        case deplaces, risquesNouveaux, tientEcheancesFermes, resume, avantApres
    }

    public init(deplaces: [DeplacementSimule] = [], risquesNouveaux: [String] = [],
                tientEcheancesFermes: Bool = true, resume: String? = nil) {
        self.deplaces = deplaces
        self.risquesNouveaux = risquesNouveaux
        self.tientEcheancesFermes = tientEcheancesFermes
        self.resume = resume
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        if let imbrique = try? c.decodeIfPresent(AvantApresInterne.self, forKey: .avantApres) {
            deplaces = imbrique.deplaces
            risquesNouveaux = imbrique.risquesNouveaux
            tientEcheancesFermes = imbrique.tientEcheancesFermes
            resume = imbrique.resume
            return
        }
        let interne = try AvantApresInterne(from: decoder)
        deplaces = interne.deplaces
        risquesNouveaux = interne.risquesNouveaux
        tientEcheancesFermes = interne.tientEcheancesFermes
        resume = interne.resume
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(deplaces, forKey: .deplaces)
        try c.encode(risquesNouveaux, forKey: .risquesNouveaux)
        try c.encode(tientEcheancesFermes, forKey: .tientEcheancesFermes)
        try c.encodeIfPresent(resume, forKey: .resume)
    }

    private struct AvantApresInterne: Decodable {
        var deplaces: [DeplacementSimule]
        var risquesNouveaux: [String]
        var tientEcheancesFermes: Bool
        var resume: String?

        enum CodingKeys: String, CodingKey { case deplaces, risquesNouveaux, tientEcheancesFermes, resume }

        init(from decoder: Decoder) throws {
            let c = try decoder.container(keyedBy: CodingKeys.self)
            var i: [String] = []
            deplaces = c.listeSouple(DeplacementSimule.self, .deplaces, &i) ?? []
            if let chaines = try? c.decodeIfPresent([String].self, forKey: .risquesNouveaux) {
                risquesNouveaux = chaines
            } else if let objets = c.listeSouple(MenaceeTour.self, .risquesNouveaux, &i) {
                risquesNouveaux = objets.map { "« \($0.titre) » : \($0.phrase)" }
            } else {
                risquesNouveaux = []
            }
            tientEcheancesFermes = (try? c.decodeIfPresent(Bool.self, forKey: .tientEcheancesFermes)) ?? risquesNouveaux.isEmpty
            resume = try? c.decodeIfPresent(String.self, forKey: .resume)
            _ = i
        }
    }
}

public struct PistePlusTot: Codable, Sendable, Equatable, Identifiable {
    public var code: String
    public var libelle: String
    public var gainMin: Int?
    public var tacheCibleId: String?
    public var actionType: String?

    public var id: String { code + (tacheCibleId ?? "") }

    enum CodingKeys: String, CodingKey { case code, libelle, texte, gainMin, actionProposee }
    enum ActionKeys: String, CodingKey { case type, tacheId, id }

    public init(code: String, libelle: String, gainMin: Int? = nil, tacheCibleId: String? = nil, actionType: String? = nil) {
        self.code = code
        self.libelle = libelle
        self.gainMin = gainMin
        self.tacheCibleId = tacheCibleId
        self.actionType = actionType
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        code = (try? c.decodeIfPresent(String.self, forKey: .code)) ?? UUID().uuidString
        libelle = (try? c.decodeIfPresent(String.self, forKey: .libelle))
            ?? (try? c.decodeIfPresent(String.self, forKey: .texte))
            ?? "Avancer dans le planning"
        gainMin = try? c.decodeIfPresent(Int.self, forKey: .gainMin)
        if let a = try? c.nestedContainer(keyedBy: ActionKeys.self, forKey: .actionProposee) {
            actionType = try? a.decodeIfPresent(String.self, forKey: .type)
            tacheCibleId = (try? a.decodeIfPresent(String.self, forKey: .tacheId))
                ?? (try? a.decodeIfPresent(String.self, forKey: .id))
        } else {
            actionType = nil
            tacheCibleId = nil
        }
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(code, forKey: .code)
        try c.encode(libelle, forKey: .libelle)
        try c.encodeIfPresent(gainMin, forKey: .gainMin)
    }
}

public struct PasserPlusTot: Codable, Sendable, Equatable {
    public var id: String
    public var actuelDebut: Millis?
    public var pistes: [PistePlusTot]

    enum CodingKeys: String, CodingKey { case id, actuelDebut, pistes }

    public init(id: String, actuelDebut: Millis? = nil, pistes: [PistePlusTot] = []) {
        self.id = id
        self.actuelDebut = actuelDebut
        self.pistes = pistes
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var i: [String] = []
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? ""
        actuelDebut = (try? c.decodeIfPresent(InstantSouple.self, forKey: .actuelDebut))?.millis
        pistes = c.listeSouple(PistePlusTot.self, .pistes, &i) ?? []
        _ = i
    }
}

public struct ScenarioSoulagement: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var etiquette: String
    public var titre: String
    public var description: String
    public var effets: [String]
    public var gainMin: Int?

    enum CodingKeys: String, CodingKey { case id, etiquette, label, titre, description, resume, effets, gainMin }

    public init(id: String, etiquette: String, titre: String, description: String, effets: [String] = [], gainMin: Int? = nil) {
        self.id = id
        self.etiquette = etiquette
        self.titre = titre
        self.description = description
        self.effets = effets
        self.gainMin = gainMin
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let etiq = (try? c.decodeIfPresent(String.self, forKey: .etiquette))
            ?? (try? c.decodeIfPresent(String.self, forKey: .label))
            ?? "A"
        etiquette = etiq
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? etiq
        titre = (try? c.decodeIfPresent(String.self, forKey: .titre)) ?? "Option \(etiq)"
        description = (try? c.decodeIfPresent(String.self, forKey: .description))
            ?? (try? c.decodeIfPresent(String.self, forKey: .resume))
            ?? ""
        effets = (try? c.decodeIfPresent([String].self, forKey: .effets)) ?? []
        gainMin = try? c.decodeIfPresent(Int.self, forKey: .gainMin)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(etiquette, forKey: .etiquette)
        try c.encode(titre, forKey: .titre)
        try c.encode(description, forKey: .description)
        try c.encode(effets, forKey: .effets)
        try c.encodeIfPresent(gainMin, forKey: .gainMin)
    }
}

public struct PlanSoulagement: Codable, Sendable, Equatable {
    public var surcharge: Bool
    public var manqueMin: Int
    public var scenarios: [ScenarioSoulagement]
    public var vieillesTaches: [TacheResume]
    public var resume: String?

    enum CodingKeys: String, CodingKey { case surcharge, manqueMin, scenarios, vieillesTaches, resume }

    public init(surcharge: Bool = false, manqueMin: Int = 0, scenarios: [ScenarioSoulagement] = [],
                vieillesTaches: [TacheResume] = [], resume: String? = nil) {
        self.surcharge = surcharge
        self.manqueMin = manqueMin
        self.scenarios = scenarios
        self.vieillesTaches = vieillesTaches
        self.resume = resume
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        var i: [String] = []
        scenarios = c.listeSouple(ScenarioSoulagement.self, .scenarios, &i) ?? []
        vieillesTaches = c.listeSouple(TacheResume.self, .vieillesTaches, &i) ?? []
        manqueMin = (try? c.decodeIfPresent(Int.self, forKey: .manqueMin)) ?? 0
        surcharge = (try? c.decodeIfPresent(Bool.self, forKey: .surcharge)) ?? (!scenarios.isEmpty || manqueMin > 0)
        resume = try? c.decodeIfPresent(String.self, forKey: .resume)
        _ = i
    }
}

// MARK: - Focus & Premier domino (5 min)

public struct SessionFocus: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var tacheId: String
    public var titre: String?
    /// « focus » ou « domino5 ».
    public var mode: String
    public var debut: Millis
    public var fin: Millis
    public var dureeMin: Int?
    public var actif: Bool

    enum CodingKeys: String, CodingKey {
        case id, tacheId, titre, tacheTitre, mode, debut, debutA, fin, finPrevueA, dureeMin, minutes, prevuMin, actif, active
    }

    public init(id: String = UUID().uuidString, tacheId: String, titre: String? = nil, mode: String = "focus",
                debut: Millis, fin: Millis, dureeMin: Int? = nil, actif: Bool = true) {
        self.id = id
        self.tacheId = tacheId
        self.titre = titre
        self.mode = mode
        self.debut = debut
        self.fin = fin
        self.dureeMin = dureeMin
        self.actif = actif
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        tacheId = (try? c.decodeIfPresent(String.self, forKey: .tacheId)) ?? ""
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? tacheId
        titre = (try? c.decodeIfPresent(String.self, forKey: .titre))
            ?? (try? c.decodeIfPresent(String.self, forKey: .tacheTitre))
        mode = (try? c.decodeIfPresent(String.self, forKey: .mode)) ?? "focus"
        let d = (try? c.decodeIfPresent(InstantSouple.self, forKey: .debut))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .debutA))?.millis
            ?? Date().millis
        debut = d
        let mins = (try? c.decodeIfPresent(Int.self, forKey: .dureeMin))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .minutes))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .prevuMin))
        dureeMin = mins
        fin = (try? c.decodeIfPresent(InstantSouple.self, forKey: .fin))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .finPrevueA))?.millis
            ?? (d + Double(mins ?? (mode == "domino5" ? 5 : 25)) * 60_000)
        actif = (try? c.decodeIfPresent(Bool.self, forKey: .actif))
            ?? (try? c.decodeIfPresent(Bool.self, forKey: .active))
            ?? !tacheId.isEmpty
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(tacheId, forKey: .tacheId)
        try c.encodeIfPresent(titre, forKey: .titre)
        try c.encode(mode, forKey: .mode)
        try c.encode(debut, forKey: .debut)
        try c.encode(fin, forKey: .fin)
        try c.encodeIfPresent(dureeMin, forKey: .dureeMin)
        try c.encode(actif, forKey: .actif)
    }

    public var estDomino: Bool { mode == "domino5" }
    public var libelleMode: String { estDomino ? "Premier domino · 5 min" : "Mode Focus" }
}

// MARK: - Incubateur d'idées

public struct IdeeIncubateur: Codable, Sendable, Equatable, Identifiable {
    public var id: String
    public var texte: String
    public var creeA: Millis?
    public var domaine: String?
    public var note: String?

    enum CodingKeys: String, CodingKey {
        case id, texte, titre, createdAt, creeA, domaine, categorieVie, horaire, note
    }

    public init(id: String, texte: String, creeA: Millis? = nil, domaine: String? = nil, note: String? = nil) {
        self.id = id
        self.texte = texte
        self.creeA = creeA
        self.domaine = domaine
        self.note = note
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        id = (try? c.decodeIfPresent(String.self, forKey: .id)) ?? UUID().uuidString
        texte = (try? c.decodeIfPresent(String.self, forKey: .texte))
            ?? (try? c.decodeIfPresent(String.self, forKey: .titre))
            ?? ""
        creeA = (try? c.decodeIfPresent(InstantSouple.self, forKey: .creeA))?.millis
            ?? (try? c.decodeIfPresent(InstantSouple.self, forKey: .createdAt))?.millis
        domaine = (try? c.decodeIfPresent(String.self, forKey: .domaine))
            ?? (try? c.decodeIfPresent(String.self, forKey: .categorieVie))
            ?? (try? c.decodeIfPresent(String.self, forKey: .horaire))
        note = try? c.decodeIfPresent(String.self, forKey: .note)
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(id, forKey: .id)
        try c.encode(texte, forKey: .texte)
        try c.encodeIfPresent(creeA, forKey: .creeA)
        try c.encodeIfPresent(domaine, forKey: .domaine)
        try c.encodeIfPresent(note, forKey: .note)
    }
}

// MARK: - Bascule Motion/Google ↔ Rémy, ICS & Autonomie

public struct ApercuBascule: Codable, Sendable, Equatable {
    public var source: String?
    public var active: String?
    public var tachesCount: Int
    public var projetsCount: Int
    public var evenementsCount: Int
    public var recurrentesCount: Int
    public var dejaImporte: Bool
    public var peutDefaire: Bool
    public var exemples: [String]
    public var message: String?

    private struct DernierImportServeur: Decodable {
        var etat: String?
        var annule: Bool?
    }

    enum CodingKeys: String, CodingKey {
        case source, active, tachesCount, tachesOuvertes, taches, projetsCount, projets,
             evenementsCount, aVenirCount, evenements, recurrentesCount, recurrentsCount, recurrentes,
             dejaImporte, peutDefaire, dernierImport, exemples, message, resume
    }

    public init(source: String? = nil, active: String? = nil, tachesCount: Int = 0, projetsCount: Int = 0,
                evenementsCount: Int = 0, recurrentesCount: Int = 0, dejaImporte: Bool = false,
                peutDefaire: Bool = false, exemples: [String] = [], message: String? = nil) {
        self.source = source
        self.active = active
        self.tachesCount = tachesCount
        self.projetsCount = projetsCount
        self.evenementsCount = evenementsCount
        self.recurrentesCount = recurrentesCount
        self.dejaImporte = dejaImporte
        self.peutDefaire = peutDefaire
        self.exemples = exemples
        self.message = message
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        source = try? c.decodeIfPresent(String.self, forKey: .source)
        active = try? c.decodeIfPresent(String.self, forKey: .active)
        tachesCount = (try? c.decodeIfPresent(Int.self, forKey: .tachesCount))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .tachesOuvertes))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .taches)) ?? 0
        projetsCount = (try? c.decodeIfPresent(Int.self, forKey: .projetsCount))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .projets)) ?? 0
        evenementsCount = (try? c.decodeIfPresent(Int.self, forKey: .evenementsCount))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .aVenirCount))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .evenements)) ?? 0
        recurrentesCount = (try? c.decodeIfPresent(Int.self, forKey: .recurrentesCount))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .recurrentsCount))
            ?? (try? c.decodeIfPresent(Int.self, forKey: .recurrentes)) ?? 0
        let dernier = try? c.decodeIfPresent(DernierImportServeur.self, forKey: .dernierImport)
        let importFait = dernier?.etat == "fait" && dernier?.annule != true
        dejaImporte = (try? c.decodeIfPresent(Bool.self, forKey: .dejaImporte)) ?? importFait
        peutDefaire = (try? c.decodeIfPresent(Bool.self, forKey: .peutDefaire)) ?? importFait
        exemples = (try? c.decodeIfPresent([String].self, forKey: .exemples)) ?? []
        message = (try? c.decodeIfPresent(String.self, forKey: .message))
            ?? (try? c.decodeIfPresent(String.self, forKey: .resume))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encodeIfPresent(source, forKey: .source)
        try c.encodeIfPresent(active, forKey: .active)
        try c.encode(tachesCount, forKey: .tachesCount)
        try c.encode(projetsCount, forKey: .projetsCount)
        try c.encode(evenementsCount, forKey: .evenementsCount)
        try c.encode(recurrentesCount, forKey: .recurrentesCount)
        try c.encode(dejaImporte, forKey: .dejaImporte)
        try c.encode(peutDefaire, forKey: .peutDefaire)
        try c.encode(exemples, forKey: .exemples)
        try c.encodeIfPresent(message, forKey: .message)
    }
}

public struct RegleAutonomie: Codable, Sendable, Equatable, Identifiable {
    public var famille: String
    public var titre: String
    public var description: String
    /// 0 = Observer & proposer, 1 = Petits gestes réversibles, 2 = Réorganiser seul.
    public var niveau: Int
    public var verrouilleParLaTour: Bool?

    public var id: String { famille }

    enum CodingKeys: String, CodingKey {
        case famille, id, titre, libelle, nom, description, niveau, verrouilleParLaTour, verrouille
    }

    public init(famille: String, titre: String, description: String, niveau: Int, verrouilleParLaTour: Bool? = nil) {
        self.famille = famille
        self.titre = titre
        self.description = description
        self.niveau = niveau
        self.verrouilleParLaTour = verrouilleParLaTour
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let f = (try? c.decodeIfPresent(String.self, forKey: .famille))
            ?? (try? c.decodeIfPresent(String.self, forKey: .id))
            ?? "plan"
        famille = f
        titre = (try? c.decodeIfPresent(String.self, forKey: .titre))
            ?? (try? c.decodeIfPresent(String.self, forKey: .libelle))
            ?? (try? c.decodeIfPresent(String.self, forKey: .nom))
            ?? Self.titreParDefaut(f)
        description = (try? c.decodeIfPresent(String.self, forKey: .description)) ?? Self.descriptionParDefaut(f)
        niveau = min(2, max(0, (try? c.decodeIfPresent(Int.self, forKey: .niveau)) ?? 1))
        verrouilleParLaTour = (try? c.decodeIfPresent(Bool.self, forKey: .verrouilleParLaTour))
            ?? (try? c.decodeIfPresent(Bool.self, forKey: .verrouille))
    }

    public func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        try c.encode(famille, forKey: .famille)
        try c.encode(titre, forKey: .titre)
        try c.encode(description, forKey: .description)
        try c.encode(niveau, forKey: .niveau)
        try c.encodeIfPresent(verrouilleParLaTour, forKey: .verrouilleParLaTour)
    }

    static func titreParDefaut(_ famille: String) -> String {
        switch famille {
        case "plan", "planning": return "Recalcul du planning"
        case "listes", "carnet": return "Courses et rappels évidents"
        case "incubateur", "idees": return "Tri des idées floues"
        case "agenda", "rdv": return "Créneaux avec d'autres personnes"
        default: return famille.capitalized
        }
    }

    static func descriptionParDefaut(_ famille: String) -> String {
        switch famille {
        case "plan", "planning": return "Replacer les tâches souples quand la journée bouge."
        case "listes", "carnet": return "Ajouter un article ou un rappel explicite avec bouton Annuler."
        case "incubateur", "idees": return "Garder les pensées floues au chaud sans polluer ton planning."
        case "agenda", "rdv": return "Toujours sur ton accord explicite avant de toucher un vrai rendez-vous."
        default: return "Niveau d'initiative de Rémy pour cette famille."
        }
    }

    public static let parDefaut: [RegleAutonomie] = [
        RegleAutonomie(famille: "plan", titre: "Recalcul du planning",
                       description: "Replacer les tâches souples autour de tes rendez-vous fixes.", niveau: 2),
        RegleAutonomie(famille: "listes", titre: "Courses et rappels",
                       description: "Ranger un article ou un rappel clair, avec Annuler.", niveau: 1),
        RegleAutonomie(famille: "incubateur", titre: "Incubateur d'idées",
                       description: "Garder les pensées floues sans en faire des tâches d'office.", niveau: 1),
        RegleAutonomie(famille: "agenda", titre: "Rendez-vous partagés",
                       description: "Ne jamais déplacer un rendez-vous avec d'autres sans ton accord.", niveau: 0, verrouilleParLaTour: true),
    ]
}

public struct CleAgendaICS: Codable, Sendable, Equatable {
    public var cle: String?
    public var url: String?
}

// MARK: - Routes ClientAPI

extension ClientAPI {
    private func cheminSain(_ segment: String) -> String {
        segment.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed.subtracting(CharacterSet(charactersIn: "/"))) ?? segment
    }

    // Plan & Studio
    public func planStudio() async throws -> PlanStudio {
        try await json(PlanStudio.self, "api/plan", delai: 20)
    }

    public func recalculerPlan() async throws -> PlanStudio {
        try await json(PlanStudio.self, "api/plan/recalculer", methode: "POST", corps: [:], delai: 20)
    }

    public func simulerPlan(_ corps: [String: Any]) async throws -> AvantApresPlan {
        try await json(AvantApresPlan.self, "api/plan/simuler", methode: "POST", corps: corps, delai: 15)
    }

    public func passerPlusTot(_ tacheId: String) async throws -> PasserPlusTot {
        try await json(PasserPlusTot.self, "api/taches/\(cheminSain(tacheId))/passer-plus-tot", delai: 15)
    }

    public func ajusterPlaceTache(_ tacheId: String, corps: [String: Any]) async throws {
        try await envoyer("api/taches/\(cheminSain(tacheId))/place", methode: "PUT", corps: corps, delai: 20)
    }

    public func soulagerSemaine() async throws -> PlanSoulagement {
        try await json(PlanSoulagement.self, "api/plan/soulager", delai: 20)
    }

    public func appliquerSoulagement(scenarioId: String) async throws -> ResultatApplication {
        let d = try await brut("api/plan/soulager/appliquer", methode: "POST",
                               corps: try JSONSerialization.data(withJSONObject: ["scenarioId": scenarioId, "id": scenarioId]),
                               delai: 25)
        return (try? JSONDecoder().decode(ResultatApplication.self, from: d))
            ?? ResultatApplication(ledgerId: nil, echecs: 0, results: [], etat: "appliquee", rejoue: false, ecartees: nil)
    }

    // Horaires nommés
    public func horairesNommes() async throws -> [HoraireNomme] {
        let d = try await brut("api/horaires", delai: 15)
        if let liste = try? JSONDecoder().decode([HoraireNomme].self, from: d) { return liste }
        struct Enveloppe: Decodable { var horaires: [HoraireNomme]?; var horairesNommes: [HoraireNomme]? }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d) {
            return env.horaires ?? env.horairesNommes ?? []
        }
        throw ErreurAPI.illisible
    }

    public func enregistrerHorairesNommes(_ horaires: [HoraireNomme]) async throws -> [HoraireNomme] {
        let enc = try JSONSerialization.jsonObject(with: JSONEncoder().encode(horaires))
        let d = try await brut("api/horaires", methode: "PUT",
                               corps: try JSONSerialization.data(withJSONObject: ["horaires": enc]), delai: 20)
        if let liste = try? JSONDecoder().decode([HoraireNomme].self, from: d) { return liste }
        struct Enveloppe: Decodable { var horaires: [HoraireNomme]?; var horairesNommes: [HoraireNomme]? }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d) {
            return env.horaires ?? env.horairesNommes ?? horaires
        }
        return horaires
    }

    // Focus & Domino 5 min
    public func demarrerFocus(tacheId: String, mode: String, minutes: Int? = nil) async throws -> SessionFocus {
        var corps: [String: Any] = ["tacheId": tacheId, "mode": mode]
        if let minutes { corps["minutes"] = minutes }
        let d = try await brut("api/focus/demarrer", methode: "POST",
                               corps: try JSONSerialization.data(withJSONObject: corps), delai: 15)
        struct Enveloppe: Decodable { var session: SessionFocus?; var focus: SessionFocus? }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d), let s = env.session ?? env.focus { return s }
        if let s = try? JSONDecoder().decode(SessionFocus.self, from: d), !s.tacheId.isEmpty { return s }
        let maintenant = Date().millis
        let dur = minutes ?? (mode == "domino5" ? 5 : 25)
        return SessionFocus(tacheId: tacheId, mode: mode, debut: maintenant, fin: maintenant + Double(dur) * 60_000, dureeMin: dur)
    }

    public func prolongerFocus(minutes: Int) async throws -> SessionFocus? {
        let d = try await brut("api/focus/prolonger", methode: "POST",
                               corps: try JSONSerialization.data(withJSONObject: ["minutes": minutes]), delai: 15)
        struct Enveloppe: Decodable { var session: SessionFocus?; var focus: SessionFocus? }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d), let s = env.session ?? env.focus { return s }
        return try? JSONDecoder().decode(SessionFocus.self, from: d)
    }

    public func terminerFocus(accomplie: Bool) async throws {
        try await envoyer("api/focus/terminer", methode: "POST", corps: ["accomplie": accomplie], delai: 15)
    }

    // Incubateur
    public func ideesIncubateur() async throws -> [IdeeIncubateur] {
        let d = try await brut("api/incubateur", delai: 15)
        if let liste = try? JSONDecoder().decode([IdeeIncubateur].self, from: d) { return liste }
        struct Enveloppe: Decodable {
            var elements: [IdeeIncubateur]?
            var idees: [IdeeIncubateur]?
            var items: [IdeeIncubateur]?
        }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d) {
            return env.elements ?? env.idees ?? env.items ?? []
        }
        return []
    }

    public func creerIdeeIncubateur(texte: String, id: String? = nil, domaine: String? = nil) async throws -> IdeeIncubateur {
        var corps: [String: Any] = ["texte": texte]
        if let id { corps["id"] = id }
        if let domaine {
            corps["domaine"] = domaine
            corps["categorieVie"] = domaine
        }
        let d = try await brut("api/incubateur", methode: "POST",
                               corps: try JSONSerialization.data(withJSONObject: corps), delai: 15)
        struct Enveloppe: Decodable {
            var element: IdeeIncubateur?
            var idee: IdeeIncubateur?
            var item: IdeeIncubateur?
        }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d), let i = env.element ?? env.idee ?? env.item { return i }
        if let i = try? JSONDecoder().decode(IdeeIncubateur.self, from: d), !i.texte.isEmpty { return i }
        return IdeeIncubateur(id: id ?? UUID().uuidString, texte: texte, creeA: Date().millis, domaine: domaine)
    }

    public func promouvoirIdeeIncubateur(_ id: String, vers cible: String, horaire: String? = nil) async throws {
        var corps: [String: Any] = ["vers": cible, "type": cible]
        if let horaire { corps["horaire"] = horaire }
        try await envoyer("api/incubateur/\(cheminSain(id))/promouvoir", methode: "POST", corps: corps, delai: 20)
    }

    public func supprimerIdeeIncubateur(_ id: String) async throws {
        try await envoyer("api/incubateur/\(cheminSain(id))", methode: "DELETE", delai: 15)
    }

    // Bascule Motion/Google ↔ Rémy, ICS & Autonomie
    public func apercuBascule(_ source: String) async throws -> ApercuBascule {
        try await json(ApercuBascule.self, "api/bascule/\(cheminSain(source))", delai: 30)
    }

    public func lancerBascule(_ source: String) async throws -> ApercuBascule {
        try await json(ApercuBascule.self, "api/bascule/\(cheminSain(source))", methode: "POST", corps: [:], delai: 90)
    }

    public func defaireBascule(_ source: String) async throws -> ApercuBascule {
        try await json(ApercuBascule.self, "api/bascule/\(cheminSain(source))/defaire", methode: "POST", corps: [:], delai: 45)
    }

    public func changerSourcesPlanning(sourceTaches: String? = nil, sourceAgenda: String? = nil, relireGoogle: Bool? = nil) async throws -> Reglages {
        var corps: [String: Any] = [:]
        if let sourceTaches { corps["sourceTaches"] = sourceTaches }
        if let sourceAgenda { corps["sourceAgenda"] = sourceAgenda }
        if let relireGoogle { corps["relireGoogle"] = relireGoogle }
        return try await json(Reglages.self, "api/reglages", methode: "PUT", corps: corps)
    }

    public func renouvelerCleICS() async throws -> CleAgendaICS {
        try await json(CleAgendaICS.self, "api/agenda/ics-cle", methode: "POST", corps: [:], delai: 15)
    }

    public func autonomie() async throws -> [RegleAutonomie] {
        let d = try await brut("api/autonomie", delai: 15)
        if let liste = try? JSONDecoder().decode([RegleAutonomie].self, from: d) { return liste }
        struct Enveloppe: Decodable { var regles: [RegleAutonomie]?; var familles: [RegleAutonomie]? }
        if let env = try? JSONDecoder().decode(Enveloppe.self, from: d), let r = env.regles ?? env.familles {
            return r
        }
        if let dict = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
           let niveaux = (dict["niveaux"] as? [String: Int]) ?? (dict as? [String: Int]) {
            return RegleAutonomie.parDefaut.map { r in
                var copie = r
                if let n = niveaux[r.famille] { copie.niveau = min(2, max(0, n)) }
                return copie
            }
        }
        return RegleAutonomie.parDefaut
    }

    public func enregistrerAutonomie(_ regles: [RegleAutonomie]) async throws -> [RegleAutonomie] {
        var niveaux: [String: Int] = [:]
        for r in regles { niveaux[r.famille] = r.niveau }
        let enc = try JSONSerialization.jsonObject(with: JSONEncoder().encode(regles))
        _ = try await brut("api/autonomie", methode: "PUT",
                           corps: try JSONSerialization.data(withJSONObject: ["regles": enc, "niveaux": niveaux]), delai: 15)
        return regles
    }
}

// MARK: - États observables (Studio, Focus & Incubateur)

extension Rangement {
    static let planStudio = "plan-studio.json"
    static let incubateur = "incubateur.json"
}

@MainActor
@Observable
public final class PlanStudioModel {
    public private(set) var plan: PlanStudio?
    public private(set) var soulagement: PlanSoulagement?
    public private(set) var focus: SessionFocus?
    public private(set) var chargement = false
    public private(set) var chargementSoulagement = false
    public private(set) var erreur: String?

    @ObservationIgnored weak var app: AppModel?
    @ObservationIgnored let api: ClientAPI
    @ObservationIgnored let rangement: Rangement?
    /// Callback branché par l'app iOS pour piloter l'Activité en direct lors d'un Focus / Domino.
    @ObservationIgnored public var surFocusChange: (@MainActor (SessionFocus?, ElementJour?) async -> Void)?

    public init(api: ClientAPI, rangement: Rangement? = nil) {
        self.api = api
        self.rangement = rangement
        if let c = rangement?.copie(PlanStudio.self, Rangement.planStudio) {
            plan = c.valeur
        }
    }

    public var studioDisponible: Bool {
        app?.serveur?.sait("plan-studio-v1") == true || app?.serveur?.sait("taches-remy-v1") == true
    }

    public var focusDisponible: Bool {
        app?.serveur?.sait("focus-domino-v1") == true
    }

    public var agendaRemyDisponible: Bool {
        app?.serveur?.sait("agenda-remy-v1") == true || app?.tableau.donnees?.systeme?.estAgendaRemy == true
    }

    public var horaires: [HoraireNomme] {
        let h = plan?.horairesNommes ?? []
        return h.isEmpty ? HoraireNomme.catalogueParDefaut : h
    }

    public var focusActif: SessionFocus? {
        if let f = focus, f.actif { return f }
        if let f = app?.tableau.donnees?.systeme?.focusActif, f.actif { return f }
        return nil
    }

    public func charger() async {
        guard studioDisponible, !chargement else { return }
        chargement = true
        defer { chargement = false }
        do {
            let p = try await api.planStudio()
            plan = p
            erreur = nil
            try? rangement?.garder(p, le: Date(), Rangement.planStudio)
        } catch {
            if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return }
            erreur = (error as? LocalizedError)?.errorDescription
        }
    }

    public func vider() {
        plan = nil
        soulagement = nil
        focus = nil
        erreur = nil
        rangement?.effacer(Rangement.planStudio)
    }

    public func montrerPourCapture(plan: PlanStudio? = nil, soulagement: PlanSoulagement? = nil, focus: SessionFocus? = nil) {
        if let plan { self.plan = plan }
        if let soulagement { self.soulagement = soulagement }
        if let focus { self.focus = focus }
    }

    // MARK: Gestes rapides sur le plan (« Pas maintenant », « Épingler », « Horaire & Échéance »)

    @discardableResult
    public func pasMaintenant(_ e: ElementJour) async -> Bool {
        do {
            try await api.ajusterPlaceTache(e.id, corps: ["pasMaintenant": true])
            _ = app?.dire("« \(e.titre) » : repoussée plus tard aujourd'hui.", annuler: { [weak self] in
                Task {
                    try? await self?.api.ajusterPlaceTache(e.id, corps: ["pasMaintenant": false])
                    await self?.app?.tableau.apresGeste()
                    await self?.charger()
                }
            })
            await app?.tableau.apresGeste()
            await charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Impossible de décaler « \(e.titre) » : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    @discardableResult
    public func basculerEpingle(_ e: ElementJour, debut: Date? = nil, fin: Date? = nil) async -> Bool {
        let nouveau = !e.estEpingle
        var corps: [String: Any] = ["epingle": nouveau]
        if nouveau {
            let d = debut ?? e.debut.date
            let f = fin ?? e.finEffective.date
            corps["debut"] = Format.isoAvecFuseau(d)
            corps["fin"] = Format.isoAvecFuseau(f)
        }
        do {
            try await api.ajusterPlaceTache(e.id, corps: corps)
            let phrase = nouveau
                ? "« \(e.titre) » : épinglée à \(Format.heure(debut ?? e.debut.date))."
                : "« \(e.titre) » : désépinglée, Rémy peut la replacer."
            _ = app?.dire(phrase, annuler: { [weak self] in
                Task {
                    try? await self?.api.ajusterPlaceTache(e.id, corps: ["epingle": !nouveau])
                    await self?.app?.tableau.apresGeste()
                    await self?.charger()
                }
            })
            await app?.tableau.apresGeste()
            await charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Épinglage impossible : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    @discardableResult
    public func deplacerTache(_ e: ElementJour, vers debut: Date) async -> Bool {
        let dureeMs = max(15 * 60_000, e.finEffective - e.debut)
        let fin = Date(timeIntervalSince1970: (debut.millis + dureeMs) / 1000)
        do {
            try await api.ajusterPlaceTache(e.id, corps: [
                "epingle": true,
                "debut": Format.isoAvecFuseau(debut),
                "fin": Format.isoAvecFuseau(fin),
            ])
            _ = app?.dire("« \(e.titre) » : placée à \(Format.heure(debut)).", annuler: { [weak self] in
                Task {
                    if e.estEpingle {
                        try? await self?.api.ajusterPlaceTache(e.id, corps: [
                            "epingle": true,
                            "debut": Format.isoAvecFuseau(e.debut.date),
                            "fin": Format.isoAvecFuseau(e.finEffective.date),
                        ])
                    } else {
                        try? await self?.api.ajusterPlaceTache(e.id, corps: ["epingle": false])
                    }
                    await self?.app?.tableau.apresGeste()
                    await self?.charger()
                }
            })
            await app?.tableau.apresGeste()
            await charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Déplacement refusé : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    @discardableResult
    public func reglerHoraireEtEcheance(_ e: ElementJour, horaire: String?, echeanceType: TypeEcheance?) async -> Bool {
        var corps: [String: Any] = [:]
        if let horaire { corps["horaire"] = horaire }
        if let echeanceType { corps["echeanceType"] = echeanceType.rawValue }
        guard !corps.isEmpty else { return true }
        do {
            try await api.ajusterPlaceTache(e.id, corps: corps)
            _ = app?.dire("« \(e.titre) » : préférences mises à jour.")
            await app?.tableau.apresGeste()
            await charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Réglage non enregistré : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    // MARK: Simulation Avant / Après & Passer plus tôt

    public func simulerProlongation(_ e: ElementJour, minutes: Int) async -> AvantApresPlan? {
        guard studioDisponible else { return nil }
        return try? await api.simulerPlan([
            "action": "prolonger",
            "tacheId": e.id,
            "minutes": minutes,
        ])
    }

    public func chargerPistesPlusTot(_ tacheId: String) async -> PasserPlusTot? {
        guard studioDisponible || app?.serveur?.sait("plan-gestes-v1") == true else { return nil }
        return try? await api.passerPlusTot(tacheId)
    }

    // MARK: Soulager ma semaine

    public func chargerSoulagement() async {
        guard !chargementSoulagement else { return }
        chargementSoulagement = true
        defer { chargementSoulagement = false }
        do {
            soulagement = try await api.soulagerSemaine()
            erreur = nil
        } catch {
            if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return }
            erreur = (error as? LocalizedError)?.errorDescription ?? "Impossible de préparer les scénarios."
        }
    }

    @discardableResult
    public func appliquerScenario(_ scenario: ScenarioSoulagement) async -> Bool {
        do {
            let r = try await api.appliquerSoulagement(scenarioId: scenario.id)
            var annuler: (@MainActor () -> Void)? = nil
            if let ledger = r.ledgerId {
                annuler = { [weak self] in
                    Task {
                        guard let self else { return }
                        _ = try? await self.api.annuler(Proposition(source: "motion", resume: nil, actions: [], ledgerId: ledger))
                        _ = self.app?.dire("Semaine remise comme avant.")
                        await self.app?.tableau.apresGeste()
                        await self.chargerSoulagement()
                    }
                }
            }
            _ = app?.dire("Scénario \(scenario.etiquette) appliqué : ta semaine respire.", annuler: annuler, duree: 8)
            await app?.tableau.apresGeste()
            await charger()
            await chargerSoulagement()
            return true
        } catch {
            if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return false }
            _ = app?.dire("Scénario non appliqué : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    // MARK: Focus & Premier domino (5 min)

    @discardableResult
    public func demarrerFocus(pour e: ElementJour, domino5: Bool) async -> Bool {
        let mode = domino5 ? "domino5" : "focus"
        let minutes = domino5 ? 5 : max(5, min(90, e.dureeTotale))
        if focusDisponible {
            do {
                var s = try await api.demarrerFocus(tacheId: e.id, mode: mode, minutes: minutes)
                if s.titre == nil { s.titre = e.titre }
                focus = s
                var el = e
                el.debut = s.debut
                el.fin = s.fin
                el.duree = minutes
                await surFocusChange?(s, el)
                _ = app?.dire(domino5 ? "Premier domino : 5 min sur « \(e.titre) ». Juste lancer l'élan."
                                      : "Mode Focus : \(Format.duree(minutes: minutes)) sur « \(e.titre) ».")
                await app?.tableau.charger()
                return true
            } catch {
                if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
                _ = app?.dire("Impossible de lancer le Focus : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
                return false
            }
        }
        // Repli gracieux sur « commencer » quand la tour est antérieure à focus-domino-v1.
        let ok = await app?.tableau.commencer(id: e.id, titre: e.titre, duree: minutes) ?? false
        if ok {
            let maintenant = Date().millis
            let s = SessionFocus(tacheId: e.id, titre: e.titre, mode: mode, debut: maintenant,
                                 fin: maintenant + Double(minutes) * 60_000, dureeMin: minutes)
            focus = s
            var el = e
            el.debut = s.debut
            el.fin = s.fin
            el.duree = minutes
            await surFocusChange?(s, el)
        }
        return ok
    }

    public func prolongerFocusActif(minutes: Int = 15) async {
        guard var actuel = focusActif else { return }
        if focusDisponible, let maj = try? await api.prolongerFocus(minutes: minutes) {
            actuel = maj
        } else {
            actuel.fin += Double(minutes) * 60_000
            actuel.dureeMin = (actuel.dureeMin ?? 15) + minutes
        }
        focus = actuel
        if let e = app?.tableau.donnees?.journee?.items?.first(where: { $0.id == actuel.tacheId }) {
            var copie = e
            copie.fin = actuel.fin
            await surFocusChange?(actuel, copie)
        }
        _ = app?.dire("Focus prolongé de \(minutes) min.")
    }

    public func terminerFocusActif(accomplie: Bool) async {
        let courant = focusActif
        focus = nil
        if focusDisponible {
            try? await api.terminerFocus(accomplie: accomplie)
        }
        await surFocusChange?(nil, nil)
        if accomplie, let c = courant {
            _ = await app?.tableau.terminer(id: c.tacheId, titre: c.titre ?? "Tâche")
        } else {
            _ = app?.dire("Pause enregistrée. La suite reste prête quand tu veux.")
            await app?.tableau.charger()
        }
    }

    // MARK: Rendez-vous de l'agenda natif Rémy

    @discardableResult
    public func creerRendezVous(titre: String, debut: Date, dureeMin: Int, lieu: String? = nil) async -> Bool {
        let propre = titre.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !propre.isEmpty else { return false }
        let fin = debut.addingTimeInterval(Double(max(15, dureeMin)) * 60)
        let action = ActionProposee(type: "creer", titre: propre, debut: Format.isoAvecFuseau(debut),
                                    fin: Format.isoAvecFuseau(fin), lieu: lieu?.isEmpty == true ? nil : lieu,
                                    duree: .nombre(Double(max(15, dureeMin))))
        let p = Proposition(source: "agenda", resume: "Créé depuis l'iPhone", actions: [action])
        do {
            let r = try await api.appliquer(p, convId: nil, index: nil, idCommande: UUID().uuidString)
            let res = r.results?.first
            if (r.echecs ?? 0) > 0 || res?.ok == false {
                _ = app?.dire("Agenda : \(res?.erreur ?? "création refusée").")
                return false
            }
            var annuler: (@MainActor () -> Void)? = nil
            if let ledger = r.ledgerId {
                annuler = { [weak self] in
                    Task {
                        _ = try? await self?.api.annuler(Proposition(source: "agenda", resume: nil, actions: [], ledgerId: ledger))
                        _ = self?.app?.dire("Rendez-vous « \(propre) » retiré.")
                        await self?.app?.tableau.apresGeste()
                    }
                }
            }
            _ = app?.dire("Ajouté à l'agenda : « \(propre) » à \(Format.heure(debut)).", annuler: annuler)
            await app?.tableau.apresGeste()
            await app?.semaine.charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Impossible d'ajouter le rendez-vous : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    @discardableResult
    public func modifierRendezVous(_ e: ElementJour, titre: String, debut: Date, dureeMin: Int, lieu: String?) async -> Bool {
        guard e.estActivite else {
            _ = app?.dire("Ce rendez-vous inclut d'autres personnes : il reste protégé.")
            return false
        }
        let propre = titre.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !propre.isEmpty else { return false }
        let fin = debut.addingTimeInterval(Double(max(15, dureeMin)) * 60)
        let action = ActionProposee(type: "modifier", titre: e.titre,
                                    nouveau_titre: propre != e.titre ? propre : nil,
                                    debut: Format.isoAvecFuseau(debut),
                                    fin: Format.isoAvecFuseau(fin),
                                    lieu: lieu,
                                    duree: .nombre(Double(max(15, dureeMin))),
                                    id: e.id)
        let p = Proposition(source: "agenda", resume: "Modifié depuis l'iPhone", actions: [action])
        do {
            let r = try await api.appliquer(p, convId: nil, index: nil, idCommande: UUID().uuidString)
            let res = r.results?.first
            if (r.echecs ?? 0) > 0 || res?.ok == false {
                _ = app?.dire("Agenda : \(res?.erreur ?? "modification refusée").")
                return false
            }
            _ = app?.dire("« \(propre) » mis à jour.")
            await app?.tableau.apresGeste()
            await app?.semaine.charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Modification refusée : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    @discardableResult
    public func supprimerRendezVous(_ e: ElementJour) async -> Bool {
        guard e.estActivite else {
            _ = app?.dire("Ce rendez-vous inclut d'autres personnes : il ne se supprime pas d'ici.")
            return false
        }
        let action = ActionProposee(type: "supprimer", titre: e.titre, id: e.id)
        let p = Proposition(source: "agenda", resume: "Supprimé depuis l'iPhone", actions: [action])
        do {
            let r = try await api.appliquer(p, convId: nil, index: nil, idCommande: UUID().uuidString)
            let res = r.results?.first
            if (r.echecs ?? 0) > 0 || res?.ok == false {
                _ = app?.dire("Agenda : \(res?.erreur ?? "suppression refusée").")
                return false
            }
            var annuler: (@MainActor () -> Void)? = nil
            if let ledger = r.ledgerId {
                annuler = { [weak self] in
                    Task {
                        _ = try? await self?.api.annuler(Proposition(source: "agenda", resume: nil, actions: [], ledgerId: ledger))
                        _ = self?.app?.dire("« \(e.titre) » remis dans l'agenda.")
                        await self?.app?.tableau.apresGeste()
                    }
                }
            }
            _ = app?.dire("« \(e.titre) » retiré de l'agenda.", annuler: annuler)
            await app?.tableau.apresGeste()
            await app?.semaine.charger()
            return true
        } catch {
            if let er = error as? ErreurAPI, er == .nonConnecte { app?.signaler(er); return false }
            _ = app?.dire("Suppression refusée : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }
}

@MainActor
@Observable
public final class IncubateurModel {
    public private(set) var idees: [IdeeIncubateur] = []
    public private(set) var chargement = false
    public private(set) var erreur: String?

    @ObservationIgnored weak var app: AppModel?
    @ObservationIgnored let api: ClientAPI
    @ObservationIgnored let rangement: Rangement?

    public init(api: ClientAPI, rangement: Rangement? = nil) {
        self.api = api
        self.rangement = rangement
        if let c = rangement?.copie([IdeeIncubateur].self, Rangement.incubateur) {
            idees = c.valeur
        }
    }

    public var disponible: Bool {
        app?.serveur?.sait("incubateur-v1") == true
    }

    public func charger() async {
        guard disponible, !chargement else { return }
        chargement = true
        defer { chargement = false }
        do {
            let lues = try await api.ideesIncubateur()
            idees = lues
            erreur = nil
            try? rangement?.garder(lues, le: Date(), Rangement.incubateur)
        } catch {
            if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return }
            erreur = (error as? LocalizedError)?.errorDescription
        }
    }

    public func vider() {
        idees = []
        erreur = nil
        rangement?.effacer(Rangement.incubateur)
    }

    public func montrerPourCapture(_ liste: [IdeeIncubateur]) {
        idees = liste
    }

    @discardableResult
    public func ajouter(_ texte: String, domaine: String? = nil) async -> Bool {
        let propre = texte.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !propre.isEmpty else { return false }
        if disponible {
            do {
                let nouvelle = try await api.creerIdeeIncubateur(texte: propre, domaine: domaine)
                idees.insert(nouvelle, at: 0)
                try? rangement?.garder(idees, le: Date(), Rangement.incubateur)
                _ = app?.dire("Gardée dans l'Incubateur : rien n'est planifié.", annuler: { [weak self] in
                    Task { await self?.supprimer(nouvelle) }
                })
                return true
            } catch {
                if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return false }
            }
        }
        return await app?.noterIdee(propre, domaine: domaine) ?? false
    }

    @discardableResult
    public func promouvoir(_ idee: IdeeIncubateur, vers cible: String, horaire: String? = nil) async -> Bool {
        let avant = idees
        idees.removeAll { $0.id == idee.id }
        do {
            if disponible {
                try await api.promouvoirIdeeIncubateur(idee.id, vers: cible, horaire: horaire ?? idee.domaine)
            } else if cible == "projet" {
                _ = await app?.noterDossier(idee.texte, parent: nil)
            } else {
                _ = await app?.noterTache(idee.texte, horaire: horaire ?? idee.domaine)
            }
            try? rangement?.garder(idees, le: Date(), Rangement.incubateur)
            _ = app?.dire(cible == "projet"
                          ? "« \(CaptureFigee.court(idee.texte)) » est devenu un projet."
                          : "« \(CaptureFigee.court(idee.texte)) » est passée dans tes tâches.")
            await app?.tableau.apresGeste()
            await app?.projets.charger()
            return true
        } catch {
            idees = avant
            if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return false }
            _ = app?.dire("Promotion impossible : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            return false
        }
    }

    public func supprimer(_ idee: IdeeIncubateur) async {
        let avant = idees
        idees.removeAll { $0.id == idee.id }
        do {
            if disponible {
                try await api.supprimerIdeeIncubateur(idee.id)
            }
            try? rangement?.garder(idees, le: Date(), Rangement.incubateur)
            _ = app?.dire("Idée retirée de l'Incubateur.", annuler: { [weak self] in
                Task { _ = await self?.ajouter(idee.texte, domaine: idee.domaine) }
            })
        } catch {
            idees = avant
            if let e = error as? ErreurAPI, e == .nonConnecte { app?.signaler(e); return }
            _ = app?.dire("Impossible de retirer l'idée : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
        }
    }
}
