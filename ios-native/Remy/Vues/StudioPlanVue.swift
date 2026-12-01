import SwiftUI
import RemyCore

// MARK: - Vues du Studio Calendrier, Simulation Avant/Après & Soulager ma semaine

/// Calcul pur des créneaux libres d'au moins `minimumMinutes` dans une journée,
/// entre 08:30 et 20:30, pour les rendre visibles et touchables dans le Studio.
enum CreneauxLibresStudio {
    struct Creneau: Identifiable, Equatable {
        let debut: Millis
        let fin: Millis
        var id: String { "\(Int(debut))-\(Int(fin))" }
        var dureeMin: Int { max(0, Int(((fin - debut) / 60_000).rounded())) }
    }

    static func calculer(items: [ElementJour], jour: ClosedRange<Millis>, minimumMinutes: Int = 45) -> [Creneau] {
        let d0 = Date(timeIntervalSince1970: jour.lowerBound / 1000)
        guard let matin = Format.calendrier.date(bySettingHour: 8, minute: 30, second: 0, of: d0)?.millis,
              let soir = Format.calendrier.date(bySettingHour: 20, minute: 30, second: 0, of: d0)?.millis,
              soir > matin else { return [] }

        let occupes = items
            .map { (debut: max(matin, $0.debut), fin: min(soir, $0.finEffective)) }
            .filter { $0.fin > $0.debut }
            .sorted { $0.debut < $1.debut }

        var fusionnes: [(debut: Millis, fin: Millis)] = []
        for bloc in occupes {
            if let dernier = fusionnes.last, bloc.debut <= dernier.fin {
                fusionnes[fusionnes.count - 1].fin = max(dernier.fin, bloc.fin)
            } else {
                fusionnes.append(bloc)
            }
        }

        var libres: [Creneau] = []
        var curseur = matin
        let seuilMs = Double(minimumMinutes) * 60_000
        for bloc in fusionnes {
            if bloc.debut - curseur >= seuilMs {
                libres.append(Creneau(debut: curseur, fin: bloc.debut))
            }
            curseur = max(curseur, bloc.fin)
        }
        if soir - curseur >= seuilMs {
            libres.append(Creneau(debut: curseur, fin: soir))
        }
        return Array(libres.prefix(4))
    }
}

// MARK: - Aperçu Avant / Après en direct (POST /api/plan/simuler)

struct ApercuAvantApresVue: View {
    @Environment(AppModel.self) private var app
    let element: ElementJour
    let minutes: Int
    let impactLocal: ImpactProlongation
    let envoi: Bool
    let confirmer: () -> Void

    @State private var simulation: AvantApresPlan?
    @State private var chargement = false

    var body: some View {
        let alerte = impactLocal.conflit != nil || simulation?.tientEcheancesFermes == false
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .top, spacing: 8) {
                Image(systemName: alerte ? "exclamationmark.triangle.fill" : "arrow.left.arrow.right.circle.fill")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(alerte ? Palette.danger : Palette.signal)
                VStack(alignment: .leading, spacing: 4) {
                    Text(simulation?.resume ?? impactLocal.phrase)
                        .font(Police.texte(14, .medium))
                        .foregroundStyle(Palette.encre)
                        .fixedSize(horizontal: false, vertical: true)
                    if chargement {
                        HStack(spacing: 6) {
                            ProgressView().controlSize(.mini)
                            Text("Calcul Avant / Après sur ta tour…")
                                .font(Police.texte(12))
                                .foregroundStyle(Palette.encre3)
                        }
                    }
                }
            }

            if let sim = simulation {
                VStack(alignment: .leading, spacing: 6) {
                    HStack(spacing: 6) {
                        Image(systemName: sim.tientEcheancesFermes ? "checkmark.shield.fill" : "exclamationmark.shield.fill")
                            .font(.system(size: 11, weight: .semibold))
                        Text(sim.tientEcheancesFermes
                             ? "Tes échéances fermes tiennent"
                             : "Attention : une échéance ferme ne tient plus")
                            .font(Police.texte(12, .semibold))
                    }
                    .foregroundStyle(sim.tientEcheancesFermes ? Palette.calme : Palette.danger)

                    if !sim.deplaces.isEmpty {
                        VStack(alignment: .leading, spacing: 4) {
                            ForEach(sim.deplaces.prefix(3)) { dep in
                                HStack(spacing: 8) {
                                    Text(dep.titre)
                                        .font(Police.texte(13, .medium))
                                        .foregroundStyle(Palette.encre)
                                        .lineLimit(1)
                                    Spacer(minLength: 6)
                                    Text(dep.phraseMouvement)
                                        .font(Police.mono(11, .medium))
                                        .foregroundStyle(dep.etatPlan == "casse" ? Palette.danger : Palette.encre2)
                                }
                            }
                            if sim.deplaces.count > 3 {
                                Text("+ \(sim.deplaces.count - 3) autre\(sim.deplaces.count - 3 > 1 ? "s" : "") bloc\(sim.deplaces.count - 3 > 1 ? "s" : "") décalé\(sim.deplaces.count - 3 > 1 ? "s" : "")")
                                    .font(Police.texte(12))
                                    .foregroundStyle(Palette.encre3)
                            }
                        }
                        .padding(10)
                        .background(Palette.surface.opacity(0.75), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    }

                    ForEach(sim.risquesNouveaux.prefix(2), id: \.self) { r in
                        Risque(texte: r)
                    }
                }
            }

            BoutonA(titre: envoi ? "…" : (alerte ? "Prolonger quand même" : "Prolonger de \(minutes) min"),
                    principal: !alerte, hauteur: 46, action: confirmer)
                .disabled(envoi)

            Text(app.tableau.donnees?.systeme?.estTachesRemy == true
                 ? "Estimation Avant / Après : Rémy recalcule la suite aussitôt."
                 : "Estimation : Motion recalcule la suite, Rémy vérifie après coup.")
                .font(Police.texte(12))
                .foregroundStyle(Palette.encre3)
        }
        .padding(14)
        .background((alerte ? Palette.danger : Palette.encre2).opacity(0.08),
                    in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .task(id: minutes) {
            guard app.studio.studioDisponible else { return }
            simulation = nil
            chargement = true
            simulation = await app.studio.simulerProlongation(element, minutes: minutes)
            chargement = false
        }
    }
}

// MARK: - « Comment passer plus tôt ? » (GET /api/taches/:id/passer-plus-tot)

struct SectionPasserPlusTot: View {
    @Environment(AppModel.self) private var app
    @Environment(EtatInterface.self) private var ui
    let element: ElementJour

    @State private var ouvert = false
    @State private var chargement = false
    @State private var resultat: PasserPlusTot?

    var body: some View {
        VStack(alignment: .leading, spacing: 8) {
            Button {
                Haptique.selection()
                withAnimation(.spring(response: 0.28, dampingFraction: 0.86)) { ouvert.toggle() }
            } label: {
                HStack(spacing: 10) {
                    Image(systemName: "bolt.horizontal.circle")
                        .font(.system(size: 16, weight: .semibold))
                        .foregroundStyle(Palette.signal)
                    Text("Comment passer plus tôt ?")
                        .font(Police.texte(15, .semibold))
                        .foregroundStyle(Palette.encre)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.system(size: 12, weight: .semibold))
                        .foregroundStyle(Palette.encre3)
                        .rotationEffect(.degrees(ouvert ? 90 : 0))
                }
                .frame(minHeight: 44)
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if ouvert {
                if chargement {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("Rémy regarde ce qui précède…")
                            .font(Police.texte(13))
                            .foregroundStyle(Palette.encre2)
                    }
                    .padding(.vertical, 4)
                } else if let pistes = resultat?.pistes, !pistes.isEmpty {
                    ForEach(pistes) { p in
                        HStack(spacing: 10) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(p.libelle)
                                    .font(Police.texte(14, .medium))
                                    .foregroundStyle(Palette.encre)
                                    .fixedSize(horizontal: false, vertical: true)
                                if let g = p.gainMin, g > 0 {
                                    Text("Gagne ~\(Format.duree(minutes: g))")
                                        .font(Police.mono(11, .semibold))
                                        .foregroundStyle(Palette.calme)
                                }
                            }
                            Spacer(minLength: 6)
                            if let cibleId = p.tacheCibleId, !cibleId.isEmpty {
                                Button("Décaler") {
                                    Haptique.leger()
                                    let factice = ElementJour(type: "tache", id: cibleId, titre: p.libelle, debut: Date().millis)
                                    ui.gerer = nil
                                    Task { _ = await app.studio.pasMaintenant(factice) }
                                }
                                .font(Police.texte(13, .semibold))
                                .foregroundStyle(Palette.signal)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(10)
                        .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                } else {
                    Text("Elle est déjà placée au premier créneau compatible avec tes rendez-vous et son horaire.")
                        .font(Police.texte(13))
                        .foregroundStyle(Palette.encre2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .task(id: ouvert) {
            guard ouvert, resultat == nil else { return }
            chargement = true
            resultat = await app.studio.chargerPistesPlusTot(element.id)
            chargement = false
        }
    }
}

// MARK: - Horaire nommé & Nature d'échéance dans « Gérer »

struct SectionHoraireEtEcheance: View {
    @Environment(AppModel.self) private var app
    let element: ElementJour
    @State private var domaine: DomaineVie
    @State private var typeEcheance: TypeEcheance
    @State private var envoi = false

    init(element: ElementJour) {
        self.element = element
        _domaine = State(initialValue: DomaineVie.depuis(horaire: element.horaire, projet: element.projet, etiquettes: element.etiquettes))
        _typeEcheance = State(initialValue: TypeEcheance.depuis(element.echeanceType))
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            VStack(alignment: .leading, spacing: 8) {
                TitreSection(texte: "Horaire & Domaine")
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(DomaineVie.allCases) { d in
                            let sel = domaine == d
                            let c = Palette.domaine(d)
                            Button {
                                guard !envoi, domaine != d else { return }
                                Haptique.selection()
                                domaine = d
                                appliquer(horaire: d.rawValue, echeance: nil)
                            } label: {
                                HStack(spacing: 5) {
                                    Image(systemName: d.symbole).font(.system(size: 12, weight: .semibold))
                                    Text(d.titre).font(Police.texte(13, .semibold))
                                }
                                .foregroundStyle(sel ? .white : Palette.encre)
                                .padding(.horizontal, 12)
                                .frame(minHeight: 44)
                                .background(sel ? c : Palette.fond2, in: Capsule())
                            }
                            .buttonStyle(Appui())
                            .accessibilityAddTraits(sel ? .isSelected : [])
                        }
                    }
                }
            }

            if element.echeance != nil || element.echeanceType != nil {
                VStack(alignment: .leading, spacing: 8) {
                    TitreSection(texte: "Nature de l'échéance")
                    HStack(spacing: 8) {
                        ForEach([TypeEcheance.ferme, .souple, .aucune]) { t in
                            let sel = typeEcheance == t
                            PuceGeste(titre: t.court, actif: sel) {
                                guard !envoi, typeEcheance != t else { return }
                                typeEcheance = t
                                appliquer(horaire: nil, echeance: t)
                            }
                            .accessibilityAddTraits(sel ? .isSelected : [])
                        }
                    }
                    Text(typeEcheance.explication)
                        .font(Police.texte(12))
                        .foregroundStyle(Palette.encre3)
                }
            }
        }
    }

    private func appliquer(horaire: String?, echeance: TypeEcheance?) {
        envoi = true
        Task {
            _ = await app.studio.reglerHoraireEtEcheance(element, horaire: horaire, echeanceType: echeance)
            envoi = false
        }
    }
}

// MARK: - Mode « Soulager ma semaine » (GET/POST /api/plan/soulager)

struct SoulagerSemaineVue: View {
    @Environment(AppModel.self) private var app
    @Environment(EtatInterface.self) private var ui
    @Environment(\.dismiss) private var fermer
    @State private var enCoursId: String?

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    entete
                    if app.studio.chargementSoulagement && app.studio.soulagement == nil {
                        Squelette(largeurs: [0.5, 0.9, 0.75, 0.85])
                            .padding(20)
                            .carte()
                    } else if let plan = app.studio.soulagement {
                        if plan.scenarios.isEmpty && plan.vieillesTaches.isEmpty {
                            etatCalme
                        } else {
                            ForEach(plan.scenarios) { s in
                                carteScenario(s)
                            }
                            if !plan.vieillesTaches.isEmpty {
                                sectionVieillesTaches(plan.vieillesTaches)
                            }
                        }
                    } else if let err = app.studio.erreur {
                        Vide(texte: err, titreAction: "Réessayer") {
                            Task { await app.studio.chargerSoulagement() }
                        }
                        .padding(20)
                        .carte()
                    } else {
                        etatCalme
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
            }
            .background(Palette.fond)
            .navigationTitle("Soulager ma semaine")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Fermer") { fermer() }
                }
            }
        }
        .presentationDetents([.large])
        .task {
            await app.studio.chargerSoulagement()
        }
    }

    @ViewBuilder
    private var entete: some View {
        let manque = app.studio.soulagement?.manqueMin ?? 0
        VStack(alignment: .leading, spacing: 8) {
            if manque > 0 {
                HStack(spacing: 6) {
                    Image(systemName: "exclamationmark.triangle.fill")
                        .font(.system(size: 12, weight: .semibold))
                    Text("\(Format.duree(minutes: manque)) de charge au-dessus de tes créneaux")
                        .font(Police.texte(13, .semibold))
                }
                .foregroundStyle(Palette.attention)
            }
            Text("Choisis un arbitrage, Rémy s'occupe du reste")
                .font(Police.titre(24))
                .foregroundStyle(Palette.encre)
            Text(app.studio.soulagement?.resume
                 ?? "Tes rendez-vous fixes et tes échéances fermes restent protégés. Tout arbitrage s'annule d'un geste.")
                .font(Police.texte(14))
                .foregroundStyle(Palette.encre2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(.horizontal, 4)
    }

    private var etatCalme: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Image(systemName: "checkmark.seal.fill")
                    .font(.system(size: 20))
                    .foregroundStyle(Palette.calme)
                Text("Ta semaine respire")
                    .font(Police.titre(22))
                    .foregroundStyle(Palette.encre)
            }
            Text("Toutes tes échéances fermes tiennent dans tes horaires sans débordement.")
                .font(Police.texte(15))
                .foregroundStyle(Palette.encre2)
        }
        .padding(20)
        .frame(maxWidth: .infinity, alignment: .leading)
        .carte()
    }

    private func carteScenario(_ s: ScenarioSoulagement) -> some View {
        let occupe = enCoursId == s.id
        return VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 10) {
                Text(s.etiquette)
                    .font(Police.mono(15, .bold))
                    .foregroundStyle(Palette.surSignal)
                    .frame(width: 32, height: 32)
                    .background(Palette.signal, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                VStack(alignment: .leading, spacing: 2) {
                    Text(s.titre)
                        .font(Police.titre(20))
                        .foregroundStyle(Palette.encre)
                    if let g = s.gainMin, g > 0 {
                        Text("Libère \(Format.duree(minutes: g))")
                            .font(Police.mono(12, .semibold))
                            .foregroundStyle(Palette.calme)
                    }
                }
                Spacer(minLength: 0)
            }

            if !s.description.isEmpty {
                Text(s.description)
                    .font(Police.texte(14))
                    .foregroundStyle(Palette.encre2)
                    .fixedSize(horizontal: false, vertical: true)
            }

            if !s.effets.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(s.effets, id: \.self) { effet in
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "arrow.turn.down.right")
                                .font(.system(size: 11, weight: .semibold))
                                .foregroundStyle(Palette.encre3)
                                .padding(.top, 3)
                            Text(effet)
                                .font(Police.texte(13, .medium))
                                .foregroundStyle(Palette.encre)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(12)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
            }

            BoutonA(titre: occupe ? "Application…" : "Choisir l'option \(s.etiquette)",
                    symbole: "checkmark", hauteur: 48) {
                guard enCoursId == nil else { return }
                enCoursId = s.id
                Haptique.moyen()
                Task {
                    let ok = await app.studio.appliquerScenario(s)
                    enCoursId = nil
                    if ok {
                        Haptique.succes()
                        fermer()
                    } else {
                        Haptique.erreur()
                    }
                }
            }
            .disabled(enCoursId != nil)
        }
        .padding(18)
        .carte(rayon: 22)
    }

    private func sectionVieillesTaches(_ taches: [TacheResume]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            TitreSection(texte: "En suspens depuis plus de 6 jours", compte: taches.count)
                .padding(.horizontal, 4)
            VStack(spacing: 0) {
                ForEach(Array(taches.enumerated()), id: \.element.id) { idx, t in
                    HStack(spacing: 10) {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(t.titre)
                                .font(Police.texte(15, .medium))
                                .foregroundStyle(Palette.encre)
                            if let p = t.projet, !p.isEmpty {
                                Text(p).font(Police.texte(12)).foregroundStyle(Palette.encre3)
                            }
                        }
                        Spacer(minLength: 6)
                        Button {
                            Haptique.leger()
                            Task {
                                if await app.incubateur.ajouter(t.titre, domaine: t.horaire) {
                                    _ = await app.tableau.terminer(id: t.id, titre: t.titre)
                                }
                            }
                        } label: {
                            Label("Incuber", systemImage: "lightbulb")
                                .font(Police.texte(13, .semibold))
                                .foregroundStyle(Palette.encre)
                                .padding(.horizontal, 10)
                                .frame(minHeight: 44)
                                .background(Palette.fond2, in: Capsule())
                        }
                        .buttonStyle(Appui())
                    }
                    .padding(.vertical, 8)
                    if idx < taches.count - 1 {
                        Rectangle().fill(Palette.filet).frame(height: 1)
                    }
                }
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 6)
            .carte(rayon: 18)
        }
    }
}

// MARK: - Création rapide dans le Studio Calendrier (tâche ou rendez-vous Rémy)

struct CreationRapideStudioFeuille: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var fermer

    let debutInitial: Date
    @State private var estRendezVous = false
    @State private var titre = ""
    @State private var lieu = ""
    @State private var debut: Date
    @State private var duree = 45
    @State private var domaine: DomaineVie = .travail
    @State private var echeanceType: TypeEcheance = .souple
    @State private var epinglerIci = true
    @State private var envoi = false

    init(debutInitial: Date) {
        self.debutInitial = debutInitial
        _debut = State(initialValue: debutInitial)
    }

    var body: some View {
        let peutRDV = app.studio.agendaRemyDisponible || app.serveur?.sait("agenda-gestes-v1") == true
        NavigationStack {
            Form {
                if peutRDV {
                    Section {
                        Picker("Type", selection: $estRendezVous) {
                            Text("Tâche").tag(false)
                            Text("Rendez-vous").tag(true)
                        }
                        .pickerStyle(.segmented)
                    }
                }
                Section(estRendezVous ? "Rendez-vous" : "Tâche") {
                    TextField(estRendezVous ? "Déjeuner, kiné, studio…" : "Préparer la maquette, appeler Léa…", text: $titre)
                    if estRendezVous {
                        TextField("Lieu (facultatif)", text: $lieu)
                    }
                }
                Section("Créneau") {
                    DatePicker("Début", selection: $debut, displayedComponents: [.date, .hourAndMinute])
                        .environment(\.locale, Format.locale)
                        .environment(\.timeZone, Format.fuseau)
                    Picker("Durée", selection: $duree) {
                        ForEach([15, 30, 45, 60, 90, 120], id: \.self) { m in
                            Text(Format.duree(minutes: m)).tag(m)
                        }
                    }
                    if !estRendezVous {
                        Toggle("Épingler exactement à cette heure", isOn: $epinglerIci)
                    }
                }
                if !estRendezVous {
                    Section("Domaine & Échéance") {
                        Picker("Domaine", selection: $domaine) {
                            ForEach(DomaineVie.allCases) { d in
                                Label(d.titre, systemImage: d.symbole).tag(d)
                            }
                        }
                        Picker("Échéance", selection: $echeanceType) {
                            ForEach(TypeEcheance.allCases) { t in
                                Text(t.libelle).tag(t)
                            }
                        }
                    }
                }
            }
            .listeAtelier()
            .navigationTitle(estRendezVous ? "Nouveau rendez-vous" : "Placer une tâche")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("Annuler") { fermer() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(envoi ? "…" : "Ajouter") {
                        Task { await valider() }
                    }
                    .disabled(envoi || titre.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
        .interactiveDismissDisabled(!titre.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
        .presentationDetents([.medium, .large])
    }

    private func valider() async {
        envoi = true
        defer { envoi = false }
        let propre = titre.trimmingCharacters(in: .whitespacesAndNewlines)
        let ok: Bool
        if estRendezVous {
            ok = await app.studio.creerRendezVous(titre: propre, debut: debut, dureeMin: duree, lieu: lieu)
        } else {
            let action = ActionProposee(
                type: "creer",
                nom: propre,
                echeance: echeanceType == .aucune ? nil : Format.isoAvecFuseau(Format.echeanceDans(jours: 0, depuis: debut)),
                debut: epinglerIci ? Format.isoAvecFuseau(debut) : nil,
                duree: .nombre(Double(duree)),
                horaire: domaine.rawValue,
                echeance_type: echeanceType.rawValue,
                epingle: epinglerIci ? true : nil
            )
            let p = Proposition(source: "motion", resume: "Créée depuis le Studio", actions: [action])
            do {
                let r = try await app.api.appliquer(p, convId: nil, index: nil, idCommande: UUID().uuidString)
                ok = (r.echecs ?? 0) == 0 && r.results?.first?.ok != false
                if ok {
                    _ = app.dire("« \(propre) » ajoutée au planning.")
                    await app.tableau.apresGeste()
                    await app.studio.charger()
                } else {
                    _ = app.dire(r.results?.first?.erreur ?? "Création refusée.")
                }
            } catch {
                _ = app.dire((error as? LocalizedError)?.errorDescription ?? "Erreur réseau.")
                ok = false
            }
        }
        if ok {
            Haptique.succes()
            fermer()
        } else {
            Haptique.erreur()
        }
    }
}
