import SwiftUI
import RemyCore

/// L'onglet « Projets » (structure du Carnet, J1.1) : les listes en tête (à
/// deux touchers au magasin), les rappels, puis tes projets Motion du plus
/// pressé au plus calme, et ce que Rémy sait de toi. Les projets sont en
/// lecture seule : ils se modifient dans Motion ou avec Rémy.
/// Le champ du haut (12/11) cherche dans tout ce qui est déjà lu : projets,
/// tâches, dossiers, idées, listes, articles, rappels (RechercheProjets).
struct ProjetsView: View {
    @Environment(AppModel.self) private var app
    @Environment(EtatInterface.self) private var ui
    @State private var memoire = false
    @State private var recherche = ""
    @State private var ficheRappel: Rappel?
    @FocusState private var champActif: Bool

    var body: some View {
        @Bindable var ui = ui
        NavigationStack(path: $ui.cheminProjets) {
            racine
                .toolbar(.hidden, for: .navigationBar)
                .navigationDestination(for: RouteProjets.self) { r in
                    switch r {
                    case .liste(let id): ListeView(id: id)
                    case .rappels: RappelsView()
                    case .noeud(let id): NoeudView(id: id)
                    case .conversations: ConversationsExternesVue()
                    case .conversationExterne(let source, let id, let autour): ConversationExterneVue(source: source, id: id, autour: autour)
                    case .sourcesConversations: SourcesConversationsVue()
                    }
                }
        }
        .tint(Palette.encre)
    }

    private var racine: some View {
        let p = app.projets
        return ScrollView {
            VStack(alignment: .leading, spacing: 22) {
                TitreEcran(titre: "Projets", surTitre: "Où tu mets ton énergie")
                champRecherche
                if enRecherche {
                    ResultatsProjetsVue(resultats: resultats, choisir: { ouvrir($0) })
                } else {
                    if app.carnet.disponible || !app.carnet.listes.isEmpty {
                        SectionListes()
                        SectionRappels()
                    } else if app.serveur != nil {
                        Vide(texte: "Listes et rappels arriveront ici avec la mise à jour de ta tour.")
                            .padding(20)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .carte()
                            .padding(.horizontal, 16)
                    }
                    etat
                    if let l = p.liste, !l.projets.isEmpty {
                        VStack(alignment: .leading, spacing: 8) {
                            HStack(alignment: .firstTextBaseline) {
                                TitreSection(texte: l.projets.count > 3 ? "Projets phares & en cours" : "En cours", compte: l.projets.count)
                                Spacer()
                                if l.projets.count > 3 {
                                    Text("Focus : 3 phares max")
                                        .font(Police.mono(11, .medium))
                                        .foregroundStyle(Palette.attention)
                                }
                            }
                            .padding(.horizontal, 6)

                            if l.projets.count > 3 {
                                Text("Garder au plus 3 projets phares actifs évite la dispersion. Les suivants peuvent attendre dans l'Incubateur.")
                                    .font(Police.texte(13))
                                    .foregroundStyle(Palette.encre2)
                                    .padding(.horizontal, 6)
                            }

                            VStack(spacing: 0) {
                                ForEach(Array(l.projets.enumerated()), id: \.element.id) { i, projet in
                                    LigneProjet(projet: projet)
                                    if i < l.projets.count - 1 {
                                        Rectangle().fill(Palette.filet).frame(height: 1).padding(.leading, 58)
                                    }
                                }
                            }
                            .padding(.horizontal, 14)
                            .carte(rayon: 18)
                            if let n = l.sansProjet, n > 0 {
                                Text("\(n) tâche\(n > 1 ? "s" : "") sans projet.")
                                    .font(Police.texte(13))
                                    .foregroundStyle(Palette.encre3)
                                    .padding(.horizontal, 6)
                            }
                        }
                        .padding(.horizontal, 16)
                    }
                    if app.incubateur.disponible || !app.incubateur.idees.isEmpty {
                        SectionIncubateur()
                            .padding(.horizontal, 16)
                    }
                    if app.organisation.dossiersDisponibles { SectionDossiers() }
                    // Tes conversations d'ailleurs : Claude Code, T3, ChatGPT (29/10).
                    if app.conversationsExternes.disponible {
                        CarteConversationsExternes().padding(.horizontal, 16)
                    }
                    CarteMemoire { memoire = true }
                    if let le = p.misAJour {
                        Text("Liste datant \(Format.depuis(le)).")
                            .font(Police.texte(12))
                            .foregroundStyle(Palette.encre3)
                            .padding(.horizontal, 22)
                    }
                }
            }
            .padding(.bottom, 48)
        }
        .scrollDismissesKeyboard(.interactively)
        .background(Palette.fond)
        .refreshable {
            async let p: Void = app.projets.charger()
            async let c: Void = app.carnet.charger()
            async let o: Void = app.organisation.charger()
            async let x: Void = app.conversationsExternes.charger()
            async let inc: Void = app.incubateur.charger()
            _ = await (p, c, o, x, inc)
        }
        .sheet(isPresented: $memoire) { MemoireView() }
        .sheet(item: $ficheRappel) { FicheRappel(rappel: $0) }
        .task { await demoRecherche() }
    }

    // MARK: Chercher (12/11)

    private var enRecherche: Bool { !recherche.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }

    /// Ce que l'app a en mémoire : rien n'est redemandé à la tour.
    private var resultats: ResultatsProjets {
        // nil : encore en lecture (l'état vide le dit) ; Motion absent : aucun projet.
        let projets: [Projet]?
        if let l = app.projets.liste {
            projets = l.motion == false ? [] : l.projets
        } else if app.projets.disponible && app.projets.erreur == nil {
            projets = nil
        } else {
            projets = []
        }
        return RechercheProjets.chercher(recherche, projets: projets, dossiers: app.organisation.dossiers,
                                         listes: app.carnet.listes, rappels: app.carnet.rappels)
    }

    private var champRecherche: some View {
        HStack(spacing: 10) {
            Image(systemName: "magnifyingglass").foregroundStyle(Palette.encre3)
                .accessibilityHidden(true)
            TextField("Chercher une tâche, une liste, un rappel…", text: $recherche)
                .font(Police.texte(16))
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled()
                .submitLabel(.search)
                .focused($champActif)
                .onSubmit { ouvrirPremier() }
                .accessibilityLabel("Chercher dans les projets, tâches, dossiers, idées, listes et rappels")
                .accessibilityIdentifier("projets.recherche")
            if !recherche.isEmpty {
                Button {
                    recherche = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(Palette.encre3).frame(width: 44, height: 44)
                }
                .accessibilityLabel("Effacer la recherche")
            }
        }
        .padding(.leading, 14)
        .frame(minHeight: 48)
        .background(Palette.surface, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 14, style: .continuous).strokeBorder(Palette.filet, lineWidth: 1))
        .padding(.horizontal, 16)
    }

    /// La touche « Rechercher » du clavier : le premier résultat.
    private func ouvrirPremier() {
        if let e = resultats.groupes.first?.elements.first { ouvrir(e) }
    }

    /// Ouvre l'écran du résultat ; la saisie reste (retour = les résultats).
    private func ouvrir(_ e: ElementTrouve) {
        Haptique.leger()
        champActif = false
        switch e.cible {
        case .projet(let id):
            if app.organisation.dossiersDisponibles {
                ui.cheminProjets.append(.noeud("motion:" + id))
            } else if let p = app.projets.liste?.projets.first(where: { $0.id == id }) {
                Task { _ = await app.preparer("Où en est le projet « \(p.nom) » ? Propose-moi les prochaines étapes.", dansFil: p.nom) }
            }
        case .tache(let t, let noeud):
            // Le projet (ou le sous-projet où elle est rangée), la tâche dans « Gérer ».
            if app.organisation.dossiersDisponibles { ui.cheminProjets.append(.noeud(noeud)) }
            let duJour = app.tableau.donnees?.journee?.items?.first { $0.id == t.id && !$0.estRendezVous }
            ui.gerer = duJour ?? ElementJour.sansCreneau(t, retard: (t.echeance ?? .infinity) < Date().millis)
        case .dossier(let id):
            ui.cheminProjets.append(.noeud(id))
        case .liste(let id):
            ui.cheminProjets.append(.liste(id))
        case .rappel(let id):
            ficheRappel = app.carnet.rappels.first { $0.id == id }
        }
    }

    /// Captures de la CI : une recherche (« demo »), une recherche sans résultat.
    private func demoRecherche() async {
        let env = ProcessInfo.processInfo.environment
        guard env["REMY_DEMO_MDP"] != nil, let ecran = env["REMY_DEMO_ECRAN"], ecran.hasPrefix("projets-recherche") else { return }
        try? await Task.sleep(nanoseconds: 2_500_000_000)
        recherche = ecran == "projets-recherche-vide" ? "trampoline" : "demo"
    }

    /// Ce qui manque, dit simplement, avec ce qui débloque.
    @ViewBuilder
    private var etat: some View {
        let p = app.projets
        if !p.disponible && p.liste == nil && app.serveur != nil {
            Vide(texte: "Ta tour n'a pas encore la mise à jour qui lit tes projets Motion.")
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .carte()
                .padding(.horizontal, 16)
        } else if let e = p.erreur {
            Vide(texte: p.liste == nil ? e : "\(e) Voici les derniers lus.", titreAction: p.chargement ? "…" : "Réessayer") {
                Task { await app.projets.charger() }
            }
            .padding(20)
            .frame(maxWidth: .infinity, alignment: .leading)
            .carte()
            .padding(.horizontal, 16)
        } else if p.liste?.motion == false {
            Vide(texte: "Motion n'est pas branché sur ta tour : tes projets s'afficheront ici dès qu'il le sera.")
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .carte()
                .padding(.horizontal, 16)
        } else if p.liste == nil {
            Squelette(largeurs: [0.6, 0.9, 0.7])
                .padding(20)
                .carte()
                .padding(.horizontal, 16)
        } else if p.liste?.projets.isEmpty == true {
            Vide(texte: "Aucun projet ouvert dans Motion.")
                .padding(20)
                .frame(maxWidth: .infinity, alignment: .leading)
                .carte()
                .padding(.horizontal, 16)
        }
    }
}

/// Un projet : sa couleur, son nom, combien de tâches, la prochaine. Toucher :
/// son arborescence (sous-projets dans Remy) ; tour d'avant : en parler à Rémy.
private struct LigneProjet: View {
    @Environment(AppModel.self) private var app
    @Environment(EtatInterface.self) private var ui
    let projet: Projet

    var body: some View {
        let couleur = Palette.projet(projet.nom)
        Button {
            Haptique.leger()
            if app.organisation.dossiersDisponibles {
                ui.cheminProjets.append(.noeud("motion:" + projet.id))
                return
            }
            Task {
                _ = await app.preparer("Où en est le projet « \(projet.nom) » ? Propose-moi les prochaines étapes.",
                                       dansFil: projet.nom)
            }
        } label: {
            HStack(spacing: 14) {
                Image(systemName: "square.stack.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(couleur)
                    .frame(width: 32, height: 32)
                    .background(couleur.opacity(0.14), in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text(projet.nom)
                        .font(Police.texte(16, .medium))
                        .foregroundStyle(Palette.encre)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(detail)
                        .font(Police.texte(13))
                        .foregroundStyle(Palette.encre2)
                        .lineLimit(2)
                    if let r = projet.enRetard, r > 0 { Risque(texte: r > 1 ? "\(r) en retard" : "1 en retard") }
                    if let m = Dependances.marqueNoeud(bloquePar: projet.bloquePar, parentBloque: nil) {
                        Label(m, systemImage: "pause.circle.fill").font(Police.texte(12, .semibold)).foregroundStyle(Palette.encre2).lineLimit(1)
                    }
                }
                Spacer(minLength: 0)
                if let s = projet.statut, !s.isEmpty {
                    Text(s)
                        .font(Police.texte(12, .semibold))
                        .foregroundStyle(Palette.encre2)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(Palette.fond2, in: Capsule())
                }
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint(app.organisation.dossiersDisponibles ? "Ouvre ses sous-projets et ses tâches" : "Prépare une question pour Rémy")
    }

    private var detail: String {
        var bits = [projet.taches == 0 ? "aucune tâche ouverte" : "\(projet.taches) tâche\(projet.taches > 1 ? "s" : "")"]
        if let t = projet.prochaine {
            bits.append("prochaine : " + t.titre + (t.echeance.map { " (\(Format.jourCourt($0.date)))" } ?? ""))
        }
        return bits.joined(separator: " · ")
    }
}

/// Ce que Rémy sait de toi : le résumé (mots, sections), et l'accès au texte.
private struct CarteMemoire: View {
    static func resume(_ m: ResumeMemoire?) -> String {
        guard let m else { return "Lire et corriger sa mémoire" }
        let s = m.sections > 1 ? "s" : ""
        return "\(Format.entier(m.mots)) mots · \(m.sections) section\(s) remplie\(s) sur \(m.totalSections)"
    }

    @Environment(AppModel.self) private var app
    let ouvrir: () -> Void

    var body: some View {
        let m = app.tableau.donnees?.memoire
        VStack(alignment: .leading, spacing: 6) {
            TitreSection(texte: "Mémoire").padding(.horizontal, 6)
            bouton(m)
        }
        .padding(.horizontal, 16)
    }

    private func bouton(_ m: ResumeMemoire?) -> some View {
        Button {
            Haptique.leger()
            ouvrir()
        } label: {
            HStack(spacing: 14) {
                Image(systemName: "person.text.rectangle")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(Palette.encre2)
                    .frame(width: 32, height: 32)
                    .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 9, style: .continuous))
                VStack(alignment: .leading, spacing: 3) {
                    Text("Ce que Rémy sait de toi").font(Police.texte(16, .medium)).foregroundStyle(Palette.encre)
                    Text(Self.resume(m))
                        .font(Police.texte(13))
                        .foregroundStyle(Palette.encre2)
                }
                Spacer()
                Image(systemName: "chevron.right").font(.system(size: 12, weight: .semibold)).foregroundStyle(Palette.encre3)
            }
            .padding(14)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .carte(rayon: 18)
    }
}

// MARK: - Incubateur d'idées (incubateur-v1)

struct SectionIncubateur: View {
    @Environment(AppModel.self) private var app
    @State private var saisie = ""
    @State private var envoi = false

    var body: some View {
        let inc = app.incubateur
        VStack(alignment: .leading, spacing: 8) {
            HStack(alignment: .firstTextBaseline) {
                TitreSection(texte: "Incubateur", compte: inc.idees.isEmpty ? nil : inc.idees.count)
                Spacer()
                Text("Hors planning")
                    .font(Police.mono(11, .medium))
                    .foregroundStyle(Palette.encre3)
            }
            .padding(.horizontal, 6)

            VStack(alignment: .leading, spacing: 12) {
                HStack(spacing: 8) {
                    Image(systemName: "lightbulb.max")
                        .font(.system(size: 15, weight: .semibold))
                        .foregroundStyle(Palette.signal)
                    TextField("Une piste à laisser mûrir…", text: $saisie)
                        .font(Police.texte(15))
                        .submitLabel(.done)
                        .onSubmit { ajouter() }
                    if !saisie.trimmingCharacters(in: .whitespaces).isEmpty {
                        Button(envoi ? "…" : "Garder") { ajouter() }
                            .font(Police.texte(14, .semibold))
                            .foregroundStyle(Palette.signal)
                            .frame(minWidth: 44, minHeight: 44)
                            .buttonStyle(.plain)
                            .disabled(envoi)
                    }
                }
                .padding(.horizontal, 12)
                .frame(minHeight: 46)
                .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))

                if inc.idees.isEmpty {
                    Text("Aucune piste en attente : les idées floues restent ici au chaud tant qu'elles ne sont pas prêtes à devenir une tâche ou un projet.")
                        .font(Police.texte(13))
                        .foregroundStyle(Palette.encre2)
                        .fixedSize(horizontal: false, vertical: true)
                } else {
                    VStack(spacing: 0) {
                        ForEach(Array(inc.idees.enumerated()), id: \.element.id) { idx, idee in
                            VStack(alignment: .leading, spacing: 8) {
                                HStack(alignment: .top, spacing: 8) {
                                    Text(idee.texte)
                                        .font(Police.texte(15, .medium))
                                        .foregroundStyle(Palette.encre)
                                        .fixedSize(horizontal: false, vertical: true)
                                    Spacer(minLength: 4)
                                    if let d = idee.domaine, !d.isEmpty {
                                        BadgeDomaine(domaine: DomaineVie.depuis(horaire: d), compact: true)
                                    }
                                }
                                HStack(spacing: 8) {
                                    boutonIncubateur("→ Tâche", icone: "checkmark.circle") {
                                        Task { _ = await inc.promouvoir(idee, vers: "tache") }
                                    }
                                    boutonIncubateur("→ Projet", icone: "folder.badge.plus") {
                                        Task { _ = await inc.promouvoir(idee, vers: "projet") }
                                    }
                                    Spacer(minLength: 4)
                                    Button {
                                        Haptique.leger()
                                        Task { await inc.supprimer(idee) }
                                    } label: {
                                        Image(systemName: "trash")
                                            .font(.system(size: 13, weight: .medium))
                                            .foregroundStyle(Palette.encre3)
                                            .frame(width: 44, height: 44)
                                            .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                    .accessibilityLabel("Retirer « \(idee.texte) » de l'Incubateur")
                                }
                            }
                            .padding(.vertical, 10)
                            if idx < inc.idees.count - 1 {
                                Rectangle().fill(Palette.filet).frame(height: 1)
                            }
                        }
                    }
                }
            }
            .padding(14)
            .carte(rayon: 18)
        }
        .task { await inc.charger() }
    }

    private func boutonIncubateur(_ titre: String, icone: String, action: @escaping () -> Void) -> some View {
        Button {
            Haptique.leger()
            action()
        } label: {
            Label(titre, systemImage: icone)
                .font(Police.texte(12, .semibold))
                .foregroundStyle(Palette.encre)
                .padding(.horizontal, 10)
                .frame(minHeight: 44)
                .background(Palette.fond2, in: Capsule())
        }
        .buttonStyle(Appui())
    }

    private func ajouter() {
        let propre = saisie.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !propre.isEmpty, !envoi else { return }
        envoi = true
        Haptique.leger()
        Task {
            if await app.incubateur.ajouter(propre) {
                saisie = ""
                Haptique.succes()
            }
            envoi = false
        }
    }
}
