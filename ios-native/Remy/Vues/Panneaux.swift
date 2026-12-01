import SwiftUI
import RemyCore

// Les panneaux superposés de l'accueil (spec §4.2 à §4.4) : « Gérer » une
// tâche, et la journée à l'échelle.

/// « Gérer » : les gestes fréquents, sans vingt réglages à la fois. Le même
/// panneau pour toutes les tâches (24/10) : celles du planning, à faire ou en
/// retard. Décaler part en un toucher (avec « Annuler ») ; prolonger montre
/// d'abord ce que ça change (estimation) — rien ne part sans un second geste.
struct GererPanneau: View {
    @Environment(AppModel.self) private var app
    @Environment(EtatInterface.self) private var ui
    let e: ElementJour
    @State private var choix: Int?
    @State private var envoi = false
    /// Le choix de « Décaler » en cours d'envoi (son id).
    @State private var decalage: String?
    @State private var choixDate = false
    @State private var modifier = false
    @State private var bloquer = false
    @State private var raison = ""
    @State private var categoriser = false

    var body: some View {
        let maintenant = Date().millis
        let categories = app.organisation.noms(e.etiquettes)
        let reste = max(0, Int(((e.finEffective - maintenant) / 60_000).rounded(.up)))
        VStack(alignment: .leading, spacing: 16) {
            Capsule().fill(Palette.fond3).frame(width: 36, height: 5).frame(maxWidth: .infinity)
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 6) {
                if (e.projet ?? "").isEmpty == false || !categories.isEmpty {
                    HStack(spacing: 6) {
                        if let p = e.projet, !p.isEmpty { Puce(texte: p, couleur: Palette.projet(p)) }
                        ForEach(categories, id: \.self) { c in
                            Label(c, systemImage: "tag")
                                .font(Police.texte(13, .medium))
                                .foregroundStyle(Palette.encre2)
                                .lineLimit(1)
                        }
                    }
                }
                Text(e.titre)
                    .font(Police.titre(22))
                    .foregroundStyle(Palette.encre)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)
                Text(e.sansCreneau ? quandSansCreneau : horaires(maintenant: maintenant, reste: reste))
                    .font(Police.mono(12))
                    .foregroundStyle(e.sansCreneau && e.retard == true ? Palette.danger : Palette.encre2)
                if e.estEpingle || e.estSousTension || (e.chunks?.count ?? 0) > 1 {
                    BadgeEtatPlan(etat: e.etatPlan, epingle: e.estEpingle,
                                  morceau: (e.chunks?.count ?? 0) > 1 ? (e.chunks?.first?.index ?? 1, e.chunks?.count ?? 2) : nil)
                }
                if let pq = e.pourquoi?.texte, !pq.isEmpty {
                    HStack(alignment: .top, spacing: 6) {
                        Image(systemName: "sparkle")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(Palette.signal)
                            .padding(.top, 2)
                        Text(pq)
                            .font(Police.texte(13))
                            .foregroundStyle(Palette.encre2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.vertical, 2)
                }
                if e.bloquee == true { MarqueBloquee(raison: e.raison, par: e.bloqueePar, projet: e.projetBloque) }
                // En attente d'une tâche (ou de son projet) ET de quelque chose (le bon de commande) : les deux se disent.
                if !(e.bloqueePar ?? []).isEmpty || e.projetBloque != nil, e.attente == true { MarqueBloquee(raison: e.raison) }
                if let m = e.menaceBlocage { Risque(texte: m) }
                if let d = Dependances.marqueDebloque(e.debloque) { MarqueDebloque(texte: d) }
            }
            // La croix « Fermer » est posée en haut à droite (Surimpression).
            .padding(.trailing, 34)
            if app.studio.studioDisponible || app.studio.focusDisponible || app.serveur?.sait("plan-gestes-v1") == true {
                gestesRapidesStudio
            }
            if !e.sansCreneau { prolonger }
            decaler
            if app.studio.studioDisponible || app.serveur?.sait("plan-gestes-v1") == true {
                SectionHoraireEtEcheance(element: e)
                if !e.sansCreneau {
                    SectionPasserPlusTot(element: e)
                }
            }
            Rectangle().fill(Palette.filet).frame(height: 1)
            VStack(spacing: 0) {
                action("Modifier", detail: "Nom, durée, priorité, échéance", symbole: "pencil") { modifier = true }
                if app.tableau.categoriesDisponibles {
                    action("Catégorie", detail: categories.isEmpty ? "Voiture, Santé, Pro, Perso…" : categories.joined(separator: ", "), symbole: "tag") {
                        categoriser = true
                    }
                }
                if app.serveur?.sait("taches-etat-v1") == true {
                    // « Reprendre » lève l'attente manuelle, jamais un « bloquée par » (il se retire plus bas).
                    if Dependances.attenteManuelle(bloquee: e.bloquee, par: e.bloqueePar, attente: e.attente, projet: e.projetBloque) {
                        action("Reprendre", detail: ((e.bloqueePar ?? []).isEmpty ? e.raison : nil) ?? "Elle n'est plus en attente", symbole: "play.circle") {
                            ui.gerer = nil
                            Task { await app.tableau.bloquer(id: e.id, titre: e.titre, bloquee: false) }
                        }
                    } else {
                        action("Mettre en attente", detail: "Mise de côté, avec ce que tu attends", symbole: "pause.circle") { bloquer = true }
                    }
                }
                if app.serveur?.sait("taches-etat-v2") == true {
                    if e.commencee == true {
                        action("Remettre à sa place", detail: "Annule « commencer » : Motion garde son créneau", symbole: "arrow.uturn.backward") {
                            ui.gerer = nil
                            Task { await app.tableau.arreter(id: e.id, titre: e.titre) }
                        }
                    } else if e.sansCreneau || Jour.etat(e, maintenant: maintenant) == .avenir {
                        action("Commencer maintenant", detail: (e.bloqueePar?.first ?? e.projetBloque?.par.first).map { "Elle attend encore « \($0.libelle) » : commencer quand même" }
                               ?? "Elle devient ta tâche en cours, pour \(Format.duree(minutes: e.duree ?? e.dureeTotale))", symbole: "play.circle") {
                            ui.gerer = nil
                            Task { await app.tableau.commencer(id: e.id, titre: e.titre, duree: e.duree) }
                        }
                    }
                }
                action("En parler à Rémy", detail: choix != nil ? "Est-ce raisonnable de prolonger ? Rien ne part sans toi" : "Une question prête, envoyée seulement si tu le décides",
                       symbole: "bubble.left") {
                    if let m = choix {
                        demander(Brouillons.raisonnable(e, minutes: m, impact: ImpactProlongation.de(e, minutes: m, journee: app.semaine.journee(contenant: e) ?? app.tableau.journee)))
                    } else {
                        demander(e.sansCreneau && e.retard == true ? Brouillons.retard(e.resume) : Brouillons.tache(e.titre))
                    }
                }
            }
            // « Bloquée par… » (taches-dependances-v1) : elle attend qu'une autre tâche soit finie.
            if app.serveur?.sait("taches-dependances-v1") == true {
                SectionBloqueePar(id: e.id, titre: e.titre, initiale: e.bloqueePar ?? [])
            }
            // Le geste le plus fréquent, en bas : sous le pouce.
            BoutonA(titre: "Terminer", symbole: "checkmark", hauteur: 50) {
                ui.gerer = nil
                Cocher.tache(app, id: e.id, titre: e.titre, ui: e.sansCreneau ? nil : ui)
            }
            .accessibilityLabel("Terminer « \(e.titre) »")
        }
        .padding(20)
        .carte(rayon: 28)
        .onAppear {
            if let c = ui.choixDemo, e.duree != nil, !e.sansCreneau { choix = c }
            ui.choixDemo = nil
            // Capture de la CI : la feuille « Catégorie ».
            let env = ProcessInfo.processInfo.environment
            if env["REMY_DEMO_MDP"] != nil, env["REMY_DEMO_ECRAN"] == "categorie" { categoriser = true }
        }
        .sheet(isPresented: $modifier) {
            ModifierTache(id: e.id, titre: e.titre, echeance: e.echeance, duree: e.duree, priorite: e.priorite,
                          horaire: e.horaire, echeanceType: e.echeanceType)
        }
        .sheet(isPresented: $categoriser) { CategoriserTache(id: e.id, titre: e.titre, actuelles: e.etiquettes ?? []) }
        .sheet(isPresented: $choixDate) {
            ChoixEcheance(titre: e.titre) { date in
                choixDate = false
                envoyer(ChoixDate(id: "date", libelle: "", date: Format.echeanceDans(jours: 0, depuis: date)))
            }
        }
        .alert("En attente de quoi ?", isPresented: $bloquer) {
            TextField("Le devis, une réponse de Hugo… (facultatif)", text: $raison)
            Button("Mettre en attente") {
                let r = raison
                raison = ""
                ui.gerer = nil
                Task { await app.tableau.bloquer(id: e.id, titre: e.titre, bloquee: true, raison: r) }
            }
            Button("Annuler", role: .cancel) { raison = "" }
        } message: {
            Text("Elle reste dans ta journée, marquée « en attente », et le conseil du moment ne te la propose plus.")
        }
    }

    /// « Décaler » : une nouvelle échéance en un toucher (Motion choisit
    /// l'heure), annulable depuis le bandeau. Le calendrier pour le reste.
    private var decaler: some View {
        VStack(alignment: .leading, spacing: 10) {
            TitreSection(texte: "Décaler")
            HStack(spacing: 8) {
                ForEach(Decaler.tache(echeance: e.echeance)) { c in
                    PuceGeste(titre: decalage == c.id ? "…" : c.libelle, actif: decalage == c.id) { envoyer(c) }
                        .accessibilityLabel("Décaler : \(c.libelle.lowercased())")
                        .accessibilityHint("Nouvelle échéance ; Motion trouvera le créneau")
                }
                PuceGeste(symbole: "calendar", actif: false) { choixDate = true }
                    .frame(width: 50)
                    .accessibilityLabel("Choisir une date")
            }
            .disabled(decalage != nil)
        }
    }

    /// Reste ouvert pendant l'envoi (la puce dit « … ») ; fermé si Motion
    /// accepte (le bandeau dit où et propose « Annuler »), ouvert sinon.
    private func envoyer(_ c: ChoixDate) {
        guard decalage == nil else { return }
        decalage = c.id
        Haptique.leger()
        Task {
            let ok = await app.tableau.replanifier(id: e.id, titre: e.titre, echeance: c.date)
            decalage = nil
            if ok { ui.gerer = nil } else { Haptique.erreur() }
        }
    }

    private var gestesRapidesStudio: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                if app.studio.focusDisponible {
                    Button {
                        Haptique.moyen()
                        let cible = e
                        ui.gerer = nil
                        Task { _ = await app.studio.demarrerFocus(pour: cible, domino5: true) }
                    } label: {
                        Label("Domino 5 min", systemImage: "flame.fill")
                            .font(Police.texte(13, .semibold))
                            .foregroundStyle(Palette.signal)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(Palette.signal.opacity(0.12), in: Capsule())
                    }
                    .buttonStyle(Appui())

                    Button {
                        Haptique.moyen()
                        let cible = e
                        ui.gerer = nil
                        Task { _ = await app.studio.demarrerFocus(pour: cible, domino5: false) }
                    } label: {
                        Label("Focus", systemImage: "scope")
                            .font(Police.texte(13, .semibold))
                            .foregroundStyle(Palette.encre)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(Palette.fond2, in: Capsule())
                    }
                    .buttonStyle(Appui())
                }
                if !e.sansCreneau && (app.studio.studioDisponible || app.serveur?.sait("plan-gestes-v1") == true) {
                    Button {
                        Haptique.leger()
                        let cible = e
                        ui.gerer = nil
                        Task { _ = await app.studio.pasMaintenant(cible) }
                    } label: {
                        Label("Pas maintenant", systemImage: "arrow.uturn.right")
                            .font(Police.texte(13, .semibold))
                            .foregroundStyle(Palette.encre)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(Palette.fond2, in: Capsule())
                    }
                    .buttonStyle(Appui())

                    Button {
                        Haptique.selection()
                        let cible = e
                        ui.gerer = nil
                        Task { _ = await app.studio.basculerEpingle(cible) }
                    } label: {
                        Label(e.estEpingle ? "Désépingler" : "Épingler ici",
                              systemImage: e.estEpingle ? "pin.slash" : "pin.fill")
                            .font(Police.texte(13, .semibold))
                            .foregroundStyle(e.estEpingle ? Palette.signal : Palette.encre)
                            .padding(.horizontal, 12)
                            .frame(minHeight: 44)
                            .background(e.estEpingle ? Palette.signal.opacity(0.12) : Palette.fond2, in: Capsule())
                    }
                    .buttonStyle(Appui())
                }
            }
        }
    }

    @ViewBuilder
    private var prolonger: some View {
        let cible = app.tableau.donnees?.systeme?.estTachesRemy == true ? "Rémy" : "Motion"
        VStack(alignment: .leading, spacing: 10) {
            TitreSection(texte: "Prolonger")
            if e.duree == nil {
                // Tour pas encore à jour : elle ne transmet pas la durée.
                Text(app.serveur?.sait("duree-taches") == true
                     ? "\(cible) ne donne pas de durée à cette tâche : ouvre « Modifier » pour en fixer une."
                     : "Prolonger arrivera avec la mise à jour de ta tour.")
                    .font(Police.texte(14))
                    .foregroundStyle(Palette.encre2)
                    .fixedSize(horizontal: false, vertical: true)
            } else {
                HStack(spacing: 8) {
                    ForEach([5, 15, 30], id: \.self) { m in
                        let actif = choix == m
                        PuceGeste(titre: "+\(m) min", actif: actif) {
                            withAnimation(.snappy) { choix = actif ? nil : m }
                        }
                        .accessibilityLabel("Prolonger de \(m) minutes")
                        .accessibilityAddTraits(actif ? .isSelected : [])
                    }
                }
                if let m = choix {
                    let i = ImpactProlongation.de(e, minutes: m, journee: app.semaine.journee(contenant: e) ?? app.tableau.journee)
                    ApercuAvantApresVue(element: e, minutes: m, impactLocal: i, envoi: envoi) {
                        guard !envoi else { return }
                        envoi = true
                        Haptique.leger()
                        Task {
                            let ok = await app.tableau.prolonger(e, de: m)
                            envoi = false
                            if ok { ui.gerer = nil } else { Haptique.erreur() }
                        }
                    }
                    .transition(.opacity)
                }
            }
        }
    }

    /// « 10:15 – 11:30 · il reste 50 min · 1 h 15 au total »
    private func horaires(maintenant: Millis, reste: Int) -> String {
        var bits = ["\(Format.heure(e.debut)) – \(Format.heure(e.finEffective))"]
        // Ouverte depuis Demain ou les 7 jours : le jour d'abord.
        if let j = Format.autreJour(e.debut) { bits.insert(j, at: 0) }
        if Jour.etat(e, maintenant: maintenant) == .encours { bits.append("il reste \(Format.duree(minutes: reste))") }
        bits.append("\(Format.duree(minutes: e.dureeTotale)) au total")
        return bits.joined(separator: " · ")
    }

    /// « En retard · prévue le 20 oct. » ; « À faire aujourd'hui · avant 18:00 · 30 min »
    private var quandSansCreneau: String {
        var bits: [String] = []
        if e.retard == true {
            bits.append("En retard" + (e.echeance.map { " · prévue le " + Format.jourCourt($0.date) } ?? ""))
        } else {
            bits.append("Pas encore placée par Motion")
            if let ec = e.echeance { bits.append("avant " + Format.heure(ec)) }
        }
        if let d = e.duree { bits.append(Format.duree(minutes: d)) }
        return bits.joined(separator: " · ")
    }

    private func action(_ titre: String, detail: String, symbole: String, faire: @escaping () -> Void) -> some View {
        Button {
            Haptique.leger()
            faire()
        } label: {
            HStack(spacing: 14) {
                Image(systemName: symbole)
                    .font(.system(size: 17, weight: .medium))
                    .foregroundStyle(Palette.encre2)
                    .frame(width: 26)
                VStack(alignment: .leading, spacing: 2) {
                    Text(titre).font(Police.texte(16, .medium)).foregroundStyle(Palette.encre)
                    Text(detail).font(Police.texte(13)).foregroundStyle(Palette.encre3)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.encre3)
            }
            .frame(minHeight: 52)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func demander(_ texte: String) {
        ui.gerer = nil
        Task { _ = await app.preparer(texte, dansFil: Fils.journee(Date())) }
    }
}

/// Une puce de geste (Décaler, Prolonger) : 44 pt de haut, la même partout.
struct PuceGeste: View {
    var titre: String? = nil
    var symbole: String? = nil
    var actif = false
    let action: () -> Void

    var body: some View {
        Button {
            Haptique.leger()
            action()
        } label: {
            Group {
                if let symbole {
                    Image(systemName: symbole).font(.system(size: 16, weight: .semibold))
                } else {
                    Text(titre ?? "").lineLimit(1).minimumScaleFactor(0.75)
                }
            }
            .font(Police.texte(15, .semibold))
            .foregroundStyle(actif ? Palette.fond : Palette.encre)
            .padding(.horizontal, 6)
            .frame(maxWidth: .infinity, minHeight: 44)
            .background(actif ? Palette.encre : Palette.fond2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .contentShape(Rectangle())
        }
        .buttonStyle(Appui())
    }
}

/// Une échéance au calendrier (« Décaler » › 📅) : Motion trouve le créneau.
struct ChoixEcheance: View {
    let titre: String
    let valider: (Date) -> Void
    @Environment(\.dismiss) private var fermer
    @State private var date = Format.echeanceDans(jours: 1)

    var body: some View {
        NavigationStack {
            DatePicker("Échéance", selection: $date, in: Date()..., displayedComponents: .date)
                .datePickerStyle(.graphical)
                .environment(\.locale, Format.locale)
                .environment(\.timeZone, Format.fuseau)
                .padding(.horizontal, 18)
                .navigationTitle(titre)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("Annuler") { fermer() } }
                    ToolbarItem(placement: .confirmationAction) { Button("Décaler") { valider(date) } }
                }
        }
        .presentationDetents([.medium, .large])
    }
}

/// Modifier une tâche Motion : nom, échéance, durée, priorité. Seuls les
/// champs changés partent ; Motion recalcule le créneau.
struct ModifierTache: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var fermer
    let id: String
    let titre: String
    let echeanceInitiale: Date?
    let dureeInitiale: Int?
    let prioriteInitiale: String?
    let horaireInitial: String?
    let echeanceTypeInitiale: String?
    @State private var nom: String
    @State private var avecEcheance: Bool
    @State private var echeance: Date
    @State private var duree: Int
    @State private var priorite: String
    @State private var horaire: String
    @State private var echeanceType: TypeEcheance
    @State private var envoi = false

    static let priorites: [(String, String)] = [("ASAP", "Urgente"), ("HIGH", "Importante"), ("MEDIUM", "Normale"), ("LOW", "Basse")]

    init(id: String, titre: String, echeance: Millis?, duree: Int?, priorite: String?,
         horaire: String? = nil, echeanceType: String? = nil) {
        self.id = id
        self.titre = titre
        echeanceInitiale = echeance?.date
        dureeInitiale = duree
        prioriteInitiale = priorite?.uppercased()
        horaireInitial = horaire
        echeanceTypeInitiale = echeanceType
        _nom = State(initialValue: titre)
        _avecEcheance = State(initialValue: echeance != nil)
        _echeance = State(initialValue: echeance?.date ?? Format.echeanceDans(jours: 1))
        _duree = State(initialValue: duree ?? 30)
        _priorite = State(initialValue: priorite?.uppercased() ?? "MEDIUM")
        _horaire = State(initialValue: horaire ?? DomaineVie.travail.rawValue)
        _echeanceType = State(initialValue: TypeEcheance.depuis(echeanceType))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section("Nom") {
                    TextField("Nom", text: $nom, axis: .vertical)
                }
                Section("Échéance") {
                    Toggle("Une échéance", isOn: $avecEcheance)
                    if avecEcheance {
                        DatePicker("Avant le", selection: $echeance)
                            .environment(\.locale, Format.locale)
                            .environment(\.timeZone, Format.fuseau)
                        if app.studio.studioDisponible {
                            Picker("Nature", selection: $echeanceType) {
                                Text("Ferme").tag(TypeEcheance.ferme)
                                Text("Souple").tag(TypeEcheance.souple)
                            }
                            .pickerStyle(.segmented)
                        }
                    }
                }
                if app.studio.studioDisponible {
                    Section("Horaire & Domaine") {
                        Picker("Horaire", selection: $horaire) {
                            ForEach(DomaineVie.allCases) { d in
                                Label(d.titre, systemImage: d.symbole).tag(d.rawValue)
                            }
                        }
                    }
                }
                Section {
                    Stepper(value: $duree, in: 5...480, step: 5) {
                        HStack {
                            Text("Durée")
                            Spacer()
                            Text(Format.duree(minutes: duree)).font(Police.mono(15)).foregroundStyle(Palette.encre2)
                        }
                    }
                } footer: {
                    Text(dureeInitiale == nil ? "Fixer une durée aide Rémy à lui trouver le bon créneau." : "")
                }
                Section("Priorité") {
                    Picker("Priorité", selection: $priorite) {
                        ForEach(Self.priorites, id: \.0) { Text($0.1).tag($0.0) }
                    }
                    .pickerStyle(.segmented)
                }
            }
            .scrollContentBackground(.hidden)
            .background(Palette.fond)
            .navigationTitle("Modifier")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { fermer() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button(envoi ? "…" : "Enregistrer") { Task { await enregistrer() } }
                        .disabled(envoi || !change || nom.trimmingCharacters(in: .whitespaces).isEmpty)
                }
            }
        }
        .presentationDetents([.large])
    }

    private var change: Bool {
        nom != titre || (avecEcheance && echeance != echeanceInitiale) || duree != (dureeInitiale ?? -1)
            || priorite != (prioriteInitiale ?? "")
            || (app.studio.studioDisponible && (horaire != (horaireInitial ?? "") || echeanceType.rawValue != (echeanceTypeInitiale ?? "")))
    }

    private func enregistrer() async {
        envoi = true
        defer { envoi = false }
        let ok = await app.tableau.modifier(
            id: id, titre: titre,
            nouveauTitre: nom != titre ? nom : nil,
            echeance: avecEcheance && echeance != echeanceInitiale ? echeance : nil,
            duree: duree != dureeInitiale ? duree : nil,
            priorite: priorite != prioriteInitiale ? priorite : nil,
            horaire: app.studio.studioDisponible && horaire != horaireInitial ? horaire : nil,
            echeanceType: app.studio.studioDisponible && avecEcheance ? echeanceType.rawValue : nil)
        if ok { fermer() } else { Haptique.erreur() }
    }
}

/// La journée à l'échelle (spec §4.3) : une tâche de 15 min n'a pas la hauteur
/// d'une tâche de deux heures. Deux éléments qui se chevauchent se partagent la
/// largeur. Fermeture : toucher à l'extérieur, ou la croix.
/// Depuis le 24/10 (semaine-v1) : Aujourd'hui | Demain | 7 jours, et un jour
/// de la semaine touché s'ouvre à l'échelle, avec les mêmes gestes.
struct JourneeEtendue: View {
    @Environment(AppModel.self) private var app
    @Environment(EtatInterface.self) private var ui
    private let echelle: CGFloat = 1.18
    @State private var portee: PorteeEchelle = .aujourdhui
    @State private var filtreDomaine: DomaineVie? = nil
    @State private var creationPourDebut: IdentifiableDate? = nil

    private struct IdentifiableDate: Identifiable {
        let id = UUID()
        let date: Date
    }

    var body: some View {
        VStack(spacing: 0) {
            HStack(alignment: .center, spacing: 4) {
                if SegmentEchelle.estJour(portee) {
                    Button {
                        Haptique.leger()
                        withAnimation(.easeOut(duration: 0.18)) { portee = .semaine }
                    } label: {
                        Image(systemName: "chevron.left")
                            .font(.system(size: 16, weight: .semibold))
                            .foregroundStyle(Palette.encre)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Retour aux 7 jours")
                }
                VStack(alignment: .leading, spacing: 2) {
                    Text(titre).font(Police.titre(22)).foregroundStyle(Palette.encre)
                    Text(sousTitre).font(Police.texte(13)).foregroundStyle(Palette.encre2)
                }
                .padding(.leading, SegmentEchelle.estJour(portee) ? 0 : 18)
                Spacer(minLength: 4)
                if app.studio.studioDisponible {
                    Button {
                        Haptique.moyen()
                        ui.journeeEtendue = false
                        ui.soulagerOuvert = true
                    } label: {
                        Image(systemName: "wand.and.stars")
                            .font(.system(size: 15, weight: .semibold))
                            .foregroundStyle(Palette.signal)
                            .frame(width: 34, height: 34)
                            .background(Palette.signal.opacity(0.12), in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Soulager ma semaine")

                    Button {
                        Haptique.leger()
                        creationPourDebut = IdentifiableDate(date: dateParDefautCreation)
                    } label: {
                        Image(systemName: "plus")
                            .font(.system(size: 15, weight: .bold))
                            .foregroundStyle(Palette.encre)
                            .frame(width: 34, height: 34)
                            .background(Palette.fond2, in: Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Ajouter une tâche ou un rendez-vous")
                }
                Button { ui.journeeEtendue = false } label: {
                    Image(systemName: "xmark")
                        .font(.system(size: 13, weight: .bold))
                        .foregroundStyle(Palette.encre2)
                        .frame(width: 30, height: 30)
                        .background(Palette.fond2, in: Circle())
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .accessibilityLabel("Fermer")
            }
            .padding(.trailing, 8)
            .padding(.vertical, 10)
            if app.semaine.disponible {
                SegmentEchelle(portee: $portee)
                    .padding(.horizontal, 12)
                    .padding(.bottom, app.studio.studioDisponible ? 8 : 10)
            }
            if app.studio.studioDisponible && portee != .semaine {
                barreFiltresDomaine
                    .padding(.bottom, 8)
            }
            Rectangle().fill(Palette.filet).frame(height: 1)
            contenu
                // Glisser ← → : le jour suivant ou précédent (le défilement
                // vertical de la frise reste libre).
                .simultaneousGesture(DragGesture(minimumDistance: 30).onEnded { g in
                    let dx = g.translation.width
                    guard abs(dx) > 70, abs(dx) > abs(g.translation.height) * 2 else { return }
                    decaler(dx < 0 ? 1 : -1)
                })
        }
        .containerRelativeFrame(.vertical) { hauteur, _ in hauteur * 0.92 }
        .carte(rayon: 28)
        .sheet(item: $creationPourDebut) { cible in
            CreationRapideStudioFeuille(debutInitial: cible.date)
        }
        .onAppear {
            // Captures de la CI : la vue demandée d'emblée.
            let env = ProcessInfo.processInfo.environment
            guard env["REMY_DEMO_MDP"] != nil else { return }
            if env["REMY_DEMO_ECRAN"] == "semaine" { portee = .semaine }
            if env["REMY_DEMO_ECRAN"] == "demain" { portee = .demain }
        }
        .task(id: portee) {
            guard portee != .aujourdhui else { return }
            let vieille = app.semaine.misAJour.map { Date().timeIntervalSince($0) > 60 } ?? true
            if vieille || app.semaine.copieLocale { await app.semaine.charger() }
        }
    }

    private var dateParDefautCreation: Date {
        let base: Date
        switch portee {
        case .aujourdhui, .semaine:
            base = Date().addingTimeInterval(15 * 60)
        case .demain:
            base = Format.calendrier.date(byAdding: .day, value: 1, to: Date()) ?? Date()
        case .jour(let iso):
            base = app.semaine.jour(iso)?.debut.date ?? Date()
        }
        let cal = Format.calendrier
        let h = max(9, min(20, cal.component(.hour, from: base)))
        return cal.date(bySettingHour: h, minute: 0, second: 0, of: base) ?? base
    }

    private var barreFiltresDomaine: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 6) {
                Button {
                    Haptique.selection()
                    withAnimation(.snappy) { filtreDomaine = nil }
                } label: {
                    Text("Tous")
                        .font(Police.texte(12, .semibold))
                        .foregroundStyle(filtreDomaine == nil ? Palette.fond : Palette.encre2)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 7)
                        .background(filtreDomaine == nil ? Palette.encre : Palette.fond2, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                ForEach(DomaineVie.allCases) { d in
                    let sel = filtreDomaine == d
                    let c = Palette.domaine(d)
                    Button {
                        Haptique.selection()
                        withAnimation(.snappy) { filtreDomaine = sel ? nil : d }
                    } label: {
                        HStack(spacing: 4) {
                            Image(systemName: d.symbole).font(.system(size: 10, weight: .semibold))
                            Text(d.titre).font(Police.texte(12, .semibold))
                        }
                        .foregroundStyle(sel ? .white : Palette.encre)
                        .padding(.horizontal, 11)
                        .padding(.vertical, 7)
                        .background(sel ? c : Palette.fond2, in: Capsule())
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(.horizontal, 12)
        }
    }

    /// Le jour d'à côté, dans les 7 jours (rien depuis la vue des 7 jours).
    private func decaler(_ sens: Int) {
        guard app.semaine.disponible else { return }
        let auj = Format.jourISO(Date())
        let demain = SemaineModel.demainISO()
        let actuel: String
        switch portee {
        case .aujourdhui: actuel = auj
        case .demain: actuel = demain
        case .jour(let iso): actuel = iso
        case .semaine: return
        }
        var jours = app.semaine.jours().map(\.jour)
        if jours.isEmpty { jours = [auj, demain] }
        guard let i = jours.firstIndex(of: actuel), jours.indices.contains(i + sens) else { return }
        let cible = jours[i + sens]
        Haptique.leger()
        withAnimation(.easeOut(duration: 0.18)) {
            portee = cible == auj ? .aujourdhui : cible == demain ? .demain : .jour(cible)
        }
    }

    private var titre: String {
        switch portee {
        case .aujourdhui: return Format.jourTitre(Date())
        case .demain: return "Demain"
        case .semaine: return "Les 7 jours"
        case .jour(let iso): return app.semaine.jour(iso)?.titreLong ?? iso
        }
    }

    private var sousTitre: String {
        switch portee {
        case .semaine: return "Heures prévues sur tes heures libres"
        case .demain:
            let d = app.semaine.demain()?.titreLong
            return (d.map { $0 + " · " } ?? "") + "les durées sont à l'échelle"
        default: return "Les durées sont à l'échelle"
        }
    }

    @ViewBuilder
    private var contenu: some View {
        switch portee {
        case .aujourdhui:
            frise(app.tableau.journee?.items ?? [], jour: Self.bornesAujourdhui(), aujourdhui: true, vide: "Rien à heure fixe aujourd'hui.")
        case .demain:
            jourVue(SemaineModel.demainISO(), vide: "Rien de prévu demain : ni rendez-vous, ni tâche placée par Motion.")
        case .semaine:
            VStack(spacing: 0) {
                BandeauSemaine()
                SemaineCompacte(ouvrirJour: { iso in
                    withAnimation(.easeOut(duration: 0.18)) {
                        portee = iso == Format.jourISO(Date()) ? .aujourdhui : iso == SemaineModel.demainISO() ? .demain : .jour(iso)
                    }
                }, ouvrir: ouvrir)
            }
        case .jour(let iso):
            jourVue(iso, vide: "Rien de prévu ce jour-là : ni rendez-vous, ni tâche placée par Motion.")
        }
    }

    /// Un jour qui vient : sa charge, ses échéances pas encore tenues, puis la
    /// frise à l'échelle.
    @ViewBuilder
    private func jourVue(_ iso: String, vide: String) -> some View {
        VStack(spacing: 0) {
            BandeauSemaine()
            if let j = app.semaine.jour(iso), !j.estVide {
                ResumeJour(j: j, ouvrir: ouvrir)
                frise(j.items, jour: j.debut...max(j.debut + 3_600_000, j.fin ?? j.debut + 86_400_000),
                      aujourdhui: false, vide: "Rien à heure fixe ce jour-là.")
            } else {
                EtatSemaine(vide: vide)
            }
        }
    }

    @ViewBuilder
    private func frise(_ itemsBruts: [ElementJour], jour: ClosedRange<Millis>, aujourdhui: Bool, vide: String) -> some View {
        let items = itemsBruts.filter { e in
            guard let f = filtreDomaine else { return true }
            if e.estRendezVous { return true }
            return DomaineVie.depuis(horaire: e.horaire, projet: e.projet, etiquettes: e.etiquettes) == f
        }
        var originauxMap: [String: ElementJour] = [:]
        var indicesMorceau: [String: (Int, Int)] = [:]
        let dessines: [ElementJour] = items.flatMap { e -> [ElementJour] in
            if !e.estRendezVous, let morceaux = e.chunks, morceaux.count > 1 {
                let valides = morceaux.filter { $0.fin > $0.debut }.sorted { $0.debut < $1.debut }
                let duJour = valides.enumerated().filter { _, m in m.debut < jour.upperBound && m.fin > jour.lowerBound }
                if !duJour.isEmpty {
                    return duJour.map { idx, m in
                        var copie = e
                        copie.id = "\(e.id)#chunk-\(idx + 1)"
                        copie.debut = min(max(m.debut, jour.lowerBound), jour.upperBound)
                        copie.fin = max(copie.debut, min(m.fin, jour.upperBound))
                        originauxMap[copie.cle] = e
                        indicesMorceau[copie.cle] = (m.index ?? (idx + 1), valides.count)
                        return copie
                    }
                }
            }
            let d = Self.dansLeJour(e, jour)
            originauxMap[d.cle] = e
            return [d]
        }
        let originaux = originauxMap
        let bornes = Self.heures(dessines, jour: jour)
        let premiere = bornes.0
        let derniere = bornes.1
        let places = Couloirs.de(dessines)
        let libres = app.studio.studioDisponible && filtreDomaine == nil
            ? CreneauxLibresStudio.calculer(items: dessines, jour: jour)
            : []
        if items.isEmpty {
            VStack(spacing: 12) {
                Text(filtreDomaine != nil ? "Aucune tâche « \(filtreDomaine!.titre) » sur ce jour." : vide)
                    .font(Police.texte(15))
                    .foregroundStyle(Palette.encre2)
                    .multilineTextAlignment(.center)
                if app.studio.studioDisponible {
                    Button {
                        Haptique.leger()
                        creationPourDebut = IdentifiableDate(date: dateParDefautCreation)
                    } label: {
                        Label("Placer sur ce jour", systemImage: "plus")
                            .font(Police.texte(14, .semibold))
                            .foregroundStyle(Palette.encre)
                            .padding(.horizontal, 14)
                            .frame(minHeight: 44)
                            .background(Palette.fond2, in: Capsule())
                    }
                    .buttonStyle(Appui())
                }
            }
            .padding(20)
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else {
            ScrollViewReader { defilement in
                ScrollView {
                    ZStack(alignment: .topLeading) {
                        grille(premiere...derniere)
                        GeometryReader { g in
                            let largeur = g.size.width - 64
                            ForEach(libres) { cr in
                                let hLibre = max(28, CGFloat((cr.fin - cr.debut) / 60_000) * echelle - 6)
                                Button {
                                    Haptique.leger()
                                    creationPourDebut = IdentifiableDate(date: cr.debut.date)
                                } label: {
                                    HStack(spacing: 6) {
                                        Image(systemName: "plus.circle")
                                            .font(.system(size: 11, weight: .semibold))
                                        Text("Libre · \(Format.duree(minutes: cr.dureeMin))")
                                            .font(Police.mono(11, .medium))
                                    }
                                    .foregroundStyle(Palette.encre3)
                                    .padding(.horizontal, 10)
                                    .frame(width: largeur - 2, height: hLibre, alignment: .leading)
                                    .background(
                                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                                            .strokeBorder(Palette.filet, style: StrokeStyle(lineWidth: 1, dash: [5, 4]))
                                    )
                                }
                                .buttonStyle(.plain)
                                .offset(x: 60, y: y(cr.debut, depuis: premiere) + 3)
                                .accessibilityLabel("Créneau libre de \(Format.duree(minutes: cr.dureeMin)) à \(Format.heure(cr.debut))")
                            }
                            ForEach(dessines, id: \.cle) { d in
                                let e = originaux[d.cle] ?? d
                                let p = places[d.cle] ?? Couloirs.Place(index: 0, total: 1)
                                let l = largeur / CGFloat(p.total)
                                bloc(e, morceau: indicesMorceau[d.cle], creneau: (d.debut, d.finEffective), hauteur: hauteur(d))
                                    .frame(width: l - 2, height: hauteur(d))
                                    .clipped()
                                    .offset(x: 60 + l * CGFloat(p.index), y: y(d.debut, depuis: premiere))
                                    .onTapGesture { ouvrir(e) }
                                    .contextMenu {
                                        if !e.estRendezVous {
                                            if app.studio.focusDisponible {
                                                Button {
                                                    ui.journeeEtendue = false
                                                    Task { _ = await app.studio.demarrerFocus(pour: e, domino5: true) }
                                                } label: {
                                                    Label("Domino 5 min", systemImage: "flame.fill")
                                                }
                                            }
                                            if app.studio.studioDisponible {
                                                Button {
                                                    Task { _ = await app.studio.basculerEpingle(e) }
                                                } label: {
                                                    Label(e.estEpingle ? "Désépingler" : "Épingler à cette heure",
                                                          systemImage: e.estEpingle ? "pin.slash" : "pin.fill")
                                                }
                                                Button {
                                                    Task { _ = await app.studio.pasMaintenant(e) }
                                                } label: {
                                                    Label("Pas maintenant", systemImage: "arrow.uturn.right")
                                                }
                                            }
                                            Button {
                                                ui.journeeEtendue = false
                                                Cocher.tache(app, id: e.id, titre: e.titre, ui: ui)
                                            } label: {
                                                Label("Terminer", systemImage: "checkmark")
                                            }
                                        }
                                    }
                            }
                            if aujourdhui { ligneMaintenant(largeur: g.size.width, depuis: premiere, jusqua: derniere) }
                        }
                    }
                    .frame(height: CGFloat(derniere - premiere) * 60 * echelle + 24)
                    .padding(.horizontal, 12)
                    .padding(.top, 12)
                }
                .scrollIndicators(.hidden)
                .task {
                    try? await Task.sleep(nanoseconds: 60_000_000)
                    let depart = (aujourdhui ? Format.minuteDuJour(Date()) / 60 : (dessines.map { Format.minuteDuJour($0.debut.date) / 60 }.min() ?? premiere)) - 1
                    let h = max(premiere, min(derniere, depart))
                    defilement.scrollTo("h\(h)", anchor: .top)
                }
            }
            .id(aujourdhui ? "aujourdhui" : items.first?.cle ?? "jour")
        }
    }

    /// De la première heure utile à la dernière (8 h – 22 h au moins). Fini à
    /// minuit (ou après) : jusqu'au bout de la grille.
    static func heures(_ items: [ElementJour], jour: ClosedRange<Millis>? = nil) -> (Int, Int) {
        let debuts = items.map { Format.minuteDuJour($0.debut.date) / 60 }
        let fins = items.map { e -> Int in
            if let j = jour, e.finEffective >= j.upperBound { return 24 }
            return (Format.minuteDuJour(e.finEffective.date) + 59) / 60
        }
        return (max(0, min(8, debuts.min() ?? 8)), min(24, max(22, fins.max() ?? 22)))
    }

    /// Le bout d'un élément qui tombe dans ce jour.
    static func dansLeJour(_ e: ElementJour, _ jour: ClosedRange<Millis>) -> ElementJour {
        var d = e
        d.debut = min(max(e.debut, jour.lowerBound), jour.upperBound)
        d.fin = max(d.debut, min(e.finEffective, jour.upperBound))
        return d
    }

    /// Aujourd'hui, de minuit à minuit (heure de l'iPhone).
    static func bornesAujourdhui(_ maintenant: Date = Date()) -> ClosedRange<Millis> {
        let d0 = Format.calendrier.startOfDay(for: maintenant)
        let d1 = Format.calendrier.date(byAdding: .day, value: 1, to: d0) ?? d0.addingTimeInterval(86_400)
        return d0.millis...max(d0.millis, d1.millis)
    }

    private func grille(_ heures: ClosedRange<Int>) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(Array(heures), id: \.self) { h in
                HStack(alignment: .top, spacing: 8) {
                    Text(String(format: "%02d:00", h % 24))
                        .font(Police.mono(11, .medium))
                        .foregroundStyle(Palette.encre3)
                        .frame(width: 44, alignment: .trailing)
                        .offset(y: -7)
                    Rectangle().fill(Palette.filet).frame(height: 1)
                }
                .frame(height: h == heures.upperBound ? 12 : 60 * echelle, alignment: .top)
                .id("h\(h)")
            }
        }
    }

    private func y(_ ms: Millis, depuis premiere: Int) -> CGFloat {
        CGFloat(Format.minuteDuJour(ms.date) - premiere * 60) * echelle
    }

    private func hauteur(_ e: ElementJour) -> CGFloat {
        max(CGFloat((e.finEffective - e.debut) / 60_000) * echelle - 2, 12)
    }

    @ViewBuilder
    private func bloc(_ e: ElementJour, morceau: (Int, Int)? = nil, creneau: (Millis, Millis)? = nil, hauteur h: CGFloat) -> some View {
        let couleur = e.estRendezVous
            ? Palette.encre2
            : (e.horaire != nil
               ? Palette.domaine(DomaineVie.depuis(horaire: e.horaire, projet: e.projet, etiquettes: e.etiquettes))
               : Palette.projet(e.projet))
        let passe = Jour.etat(e, maintenant: Date().millis) == .passe
        let infoMorceau = morceau ?? ((e.chunks?.count ?? 0) > 1 ? (e.chunks?.first?.index ?? 1, e.chunks?.count ?? 2) : nil)
        let hDeb = creneau?.0 ?? e.debut
        let hFin = creneau?.1 ?? e.finEffective
        VStack(alignment: .leading, spacing: 1) {
            HStack(spacing: 4) {
                if e.estRendezVous {
                    Image(systemName: "lock.fill").font(.system(size: 9, weight: .bold))
                } else if e.estEpingle {
                    Image(systemName: "pin.fill").font(.system(size: 9, weight: .bold)).foregroundStyle(Palette.signal)
                }
                Text(e.titre).font(Police.texte(h < 22 ? 10.5 : 12, .semibold)).lineLimit(1)
                if let m = infoMorceau, m.1 > 1 {
                    Text("\(m.0)/\(m.1)")
                        .font(Police.mono(9, .semibold))
                        .foregroundStyle(Palette.encre2)
                }
                if e.retard == true || e.etatPlan == "casse" {
                    Image(systemName: "exclamationmark.triangle.fill").font(.system(size: 9)).foregroundStyle(Palette.danger)
                }
            }
            .foregroundStyle(Palette.encre)
            if h >= 38 {
                Text("\(Format.heure(hDeb)) – \(Format.heure(hFin))")
                    .font(Police.mono(11))
                    .foregroundStyle(Palette.encre2)
            }
        }
        .padding(.leading, h < 22 ? 7 : 10)
        .padding(.trailing, 6)
        .padding(.vertical, h >= 38 ? 6 : (h < 22 ? 0 : 2))
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .background(couleur.opacity(0.15), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(alignment: .leading) {
            RoundedRectangle(cornerRadius: 2, style: .continuous).fill(couleur).frame(width: 3.5).padding(.vertical, 4).padding(.leading, 3)
        }
        .overlay {
            if e.estRendezVous || e.estEpingle {
                RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(couleur.opacity(0.55), lineWidth: 1)
            }
        }
        .opacity(passe ? 0.55 : 1)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isButton)
    }

    private func ligneMaintenant(largeur: CGFloat, depuis premiere: Int, jusqua derniere: Int) -> some View {
        let m = Format.minuteDuJour(Date())
        return Group {
            if m >= premiere * 60 && m <= derniere * 60 {
                HStack(spacing: 0) {
                    Text(Format.heure(Date()))
                        .font(Police.mono(10, .semibold))
                        .foregroundStyle(.white)
                        .padding(.horizontal, 4)
                        .padding(.vertical, 1)
                        .background(Palette.signal, in: Capsule())
                    Rectangle().fill(Palette.signal).frame(height: 1.5)
                }
                .frame(width: largeur)
                .offset(x: 4, y: CGFloat(m - premiere * 60) * echelle - 8)
                .accessibilityHidden(true)
            }
        }
    }

    /// Toucher un bloc : une tâche s'ouvre dans « Gérer » ; un rendez-vous se
    /// prépare avec Rémy.
    private func ouvrir(_ e: ElementJour) {
        Haptique.leger()
        ui.journeeEtendue = false
        ui.gerer = e // tâche, activité ou rendez-vous : chacun son panneau
    }
}

// MARK: - « Bloquée par… » (taches-dependances-v1)

/// Ce que la tâche attend : chaque ligne se retire (44 pt), « Choisir… »
/// ouvre la recherche parmi les tâches ouvertes. Chaque geste est dit (avec
/// « Annuler ») ; un refus de la tour aussi, et la liste reste comme avant.
struct SectionBloqueePar: View {
    @Environment(AppModel.self) private var app
    let id: String
    let titre: String
    let initiale: [LienTache]
    /// Un projet ou un dossier (projets-bloques-v1) : « Bloqué par… », au masculin.
    var noeud = false
    @State private var liste: [LienTache] = []
    @State private var envoi: String?
    @State private var choisir = false

    var body: some View {
        let mots = Dependances.textes(noeud: noeud)
        VStack(alignment: .leading, spacing: 8) {
            TitreSection(texte: mots.titre)
            if liste.isEmpty {
                Text(mots.rien)
                    .font(Police.texte(14))
                    .foregroundStyle(Palette.encre2)
            }
            ForEach(liste) { b in
                HStack(spacing: 10) {
                    Image(systemName: "pause.circle").foregroundStyle(Palette.encre2)
                    Text(b.libelle)
                        .font(Police.texte(15))
                        .foregroundStyle(Palette.encre)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    Button(envoi == b.id ? "…" : "Retirer") { retirer(b) }
                        // Dans une ligne de List (Projets), seul ce bouton répond.
                        .buttonStyle(.borderless)
                        .font(Police.texte(14, .semibold))
                        .foregroundStyle(Palette.signal)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                        .disabled(envoi != nil)
                        .accessibilityLabel("Ne plus attendre « \(b.libelle) »")
                }
                .padding(.leading, 12)
                .padding(.trailing, 4)
                .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            }
            Button {
                Haptique.leger()
                choisir = true
            } label: {
                Label(liste.isEmpty ? mots.choisir : mots.ajouter, systemImage: "plus")
                    .font(Police.texte(15, .medium))
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .foregroundStyle(Palette.encre)
            .disabled(envoi != nil)
            Text(mots.note)
                .font(Police.texte(12))
                .foregroundStyle(Palette.encre3)
                .fixedSize(horizontal: false, vertical: true)
        }
        .onAppear { liste = initiale }
        .sheet(isPresented: $choisir) {
            ChoixBloquante(id: id, titre: titre, deja: liste.map(\.id)) { b in
                ajouter(b)
            }
        }
    }

    private func retirer(_ b: LienTache) {
        let nouvelle = liste.filter { $0.id != b.id }
        let mots = Dependances.textes(noeud: noeud)
        enregistrer(nouvelle, cle: b.id, phrase: nouvelle.isEmpty ? "« \(titre) » \(mots.plusRien)." : "« \(titre) » n'attend plus « \(b.libelle) ».")
    }

    private func ajouter(_ b: LienTache) {
        enregistrer(liste + [b], cle: b.id, phrase: Dependances.textes(noeud: noeud).attend(titre, b.libelle))
    }

    private func enregistrer(_ nouvelle: [LienTache], cle: String, phrase: String) {
        guard envoi == nil else { return }
        envoi = cle
        let avant = liste
        Task {
            if let gardee = await app.tableau.poserBloquantes(id: id, titre: titre, liste: nouvelle, avant: avant, phrase: phrase) {
                liste = gardee
            } else {
                Haptique.erreur()
            }
            envoi = nil
        }
    }
}

/// Chercher par nom la tâche qu'elle attend (la liste Motion de la tour :
/// aucune requête Motion de plus). États : chargement, vide, rien trouvé, erreur.
struct ChoixBloquante: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var fermer
    let id: String
    let titre: String
    let deja: [String]
    let choisir: (LienTache) -> Void
    @State private var lu: ReponseDependances?
    @State private var erreur: String?
    @State private var recherche = ""

    var body: some View {
        NavigationStack {
            List {
                if let erreur {
                    Section {
                        Text(erreur).foregroundStyle(Palette.danger)
                        Button("Réessayer") { Task { await lire() } }.frame(minHeight: 44)
                    }
                } else if let lu {
                    let tous = lu.taches + (avecNoeuds ? lu.noeuds ?? [] : [])
                    let liste = Dependances.candidats(tous, tache: id, deja: deja, liens: lu.liens, recherche: recherche)
                    Section {
                        if liste.isEmpty {
                            Text(Dependances.phraseVide(total: tous.filter { $0.id != id }.count, recherche: recherche))
                                .foregroundStyle(Palette.encre2)
                        }
                        ForEach(liste) { t in
                            Button {
                                Haptique.leger()
                                choisir(LienTache(id: t.id, nom: t.titre))
                                fermer()
                            } label: {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(t.titre).foregroundStyle(Palette.encre)
                                    Text(Dependances.detailChoix(t))
                                        .font(Police.texte(13))
                                        .foregroundStyle(Palette.encre2)
                                }
                                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    } header: {
                        Text(avecNoeuds ? "« \(titre) » ne commencera qu'une fois ceci fini" : "« \(titre) » ne commencera qu'une fois celle-ci finie")
                    }
                } else {
                    HStack(spacing: 12) { ProgressView(); Text("Lecture de tes tâches…").foregroundStyle(Palette.encre2) }
                        .frame(minHeight: 44)
                }
            }
            .listeAtelier()
            .searchable(text: $recherche, placement: .navigationBarDrawer(displayMode: .always), prompt: avecNoeuds ? "Chercher une tâche ou un projet" : "Chercher une tâche")
            .navigationTitle(avecNoeuds ? "Elle attend quoi ?" : "Elle attend quelle tâche ?")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { fermer() } }
            }
        }
        .presentationDetents([.medium, .large])
        .task { await lire() }
    }

    /// Les projets et dossiers aussi, quand la tour sait les faire attendre.
    private var avecNoeuds: Bool { app.serveur?.sait("projets-bloques-v1") == true }

    private func lire() async {
        erreur = nil
        do {
            lu = try await app.api.dependances()
        } catch {
            if let e = error as? ErreurAPI, e == .nonConnecte { app.signaler(e); fermer(); return }
            erreur = "Les tâches n'ont pas pu être lues : \((error as? LocalizedError)?.errorDescription ?? "erreur")."
        }
    }
}

