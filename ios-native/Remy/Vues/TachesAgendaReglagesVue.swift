import SwiftUI
import UIKit
import RemyCore

// MARK: - Réglages › Tes tâches et ton agenda
//
// Chaque bloc porte exactement son `.repere(..., dans: .tachesAgenda)` indexé
// dans `RechercheReglages.index`.

struct TachesAgendaReglagesVue: View {
    @Environment(AppModel.self) private var app
    @Environment(\.dismiss) private var fermer

    @State private var reglages: Reglages?
    @State private var apercuMotion: ApercuBascule?
    @State private var apercuGoogle: ApercuBascule?
    @State private var horaires: [HoraireNomme] = HoraireNomme.catalogueParDefaut
    @State private var reglesAutonomie: [RegleAutonomie] = RegleAutonomie.parDefaut
    @State private var chargement = true
    @State private var actionEnCours: String?
    @State private var horaireEdite: HoraireNomme?

    private var sourceTaches: String {
        reglages?.sourceTaches ?? app.tableau.donnees?.systeme?.taches ?? "motion"
    }

    private var sourceAgenda: String {
        reglages?.sourceAgenda ?? app.tableau.donnees?.systeme?.agendaSource ?? "google"
    }

    private var relireGoogle: Bool {
        reglages?.relireGoogle ?? app.tableau.donnees?.systeme?.relireGoogle ?? true
    }

    private var urlICS: String? {
        if let u = reglages?.agendaIcsUrl, !u.isEmpty { return u }
        guard let cle = reglages?.agendaIcsCle, !cle.isEmpty else { return nil }
        return app.api.base.appendingPathComponent("api/agenda.ics").absoluteString + "?cle=" + cle
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    Text("Choisis où vivent tes tâches et ton agenda. La bascule vers Rémy est réversible : rien n'est effacé dans Motion ni dans Google Calendar.")
                        .font(Police.texte(14))
                        .foregroundStyle(Palette.encre2)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 4)

                    if chargement && reglages == nil {
                        Squelette(largeurs: [0.5, 0.85, 0.7])
                            .padding(18)
                            .carte(rayon: 20)
                    }

                    blocSourceTaches
                        .repere("Source des tâches", dans: .tachesAgenda)

                    blocSourceAgenda
                        .repere("Source de l'agenda", dans: .tachesAgenda)

                    blocHoraires
                        .repere("Horaires par domaine", dans: .tachesAgenda)

                    blocICS
                        .repere("Abonnement Calendrier (.ics)", dans: .tachesAgenda)

                    blocAutonomie
                        .repere("Autonomie de Rémy", dans: .tachesAgenda)
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
                .padding(.bottom, 24)
            }
            .background(Palette.fond)
            .allerAuRepere(.tachesAgenda)
            .navigationTitle("Tes tâches et ton agenda")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Fermer") { fermer() }
                        .font(Police.texte(16, .semibold))
                }
            }
        }
        .tint(Palette.encre)
        .sheet(item: $horaireEdite) { h in
            EditeurHoraireNommeFeuille(horaire: h) { modifie in
                if let idx = horaires.firstIndex(where: { $0.id == modifie.id }) {
                    horaires[idx] = modifie
                }
                Task { await sauvegarderHoraires() }
            }
        }
        .task { await chargerTout() }
    }

    // MARK: 1. Source des tâches

    private var blocSourceTaches: some View {
        VStack(alignment: .leading, spacing: 12) {
            enteteBloc("Source des tâches", symbole: "checklist",
                       sous: sourceTaches == "remy" ? "Planifiées sur ta tour par Rémy" : "Planifiées par Motion")

            HStack(spacing: 8) {
                piluleChoix("Motion", actif: sourceTaches == "motion") {
                    changerSource(taches: "motion", agenda: nil, relire: nil)
                }
                piluleChoix("Rémy (sur ta tour)", actif: sourceTaches == "remy") {
                    changerSource(taches: "remy", agenda: nil, relire: nil)
                }
            }

            if let ap = apercuMotion {
                resumeApercu(
                    compteur: "\(ap.tachesCount) tâche\(ap.tachesCount > 1 ? "s" : "") · \(ap.projetsCount) projet\(ap.projetsCount > 1 ? "s" : "")",
                    exemples: ap.exemples,
                    message: ap.message
                )
                HStack(spacing: 8) {
                    BoutonA(titre: actionEnCours == "motion" ? "Reprise…" : "Reprendre depuis Motion",
                            symbole: "arrow.down.doc", principal: sourceTaches != "remy", hauteur: 44) {
                        executerBascule("motion", defaire: false)
                    }
                    if ap.peutDefaire || ap.dejaImporte {
                        BoutonA(titre: "Défaire", symbole: "arrow.uturn.backward", principal: false, hauteur: 44) {
                            executerBascule("motion", defaire: true)
                        }
                        .frame(maxWidth: 120)
                    }
                }
                .disabled(actionEnCours != nil)
            }
        }
        .padding(18)
        .carte(rayon: 20)
    }

    // MARK: 2. Source de l'agenda

    private var blocSourceAgenda: some View {
        VStack(alignment: .leading, spacing: 12) {
            enteteBloc("Source de l'agenda", symbole: "calendar",
                       sous: sourceAgenda == "remy" ? "Agenda natif de Rémy sur ta tour" : "Google Calendar")

            HStack(spacing: 8) {
                piluleChoix("Google Calendar", actif: sourceAgenda == "google") {
                    changerSource(taches: nil, agenda: "google", relire: nil)
                }
                piluleChoix("Agenda Rémy", actif: sourceAgenda == "remy") {
                    changerSource(taches: nil, agenda: "remy", relire: nil)
                }
            }

            if sourceAgenda == "remy" {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("Continuer de lire Google Calendar")
                            .font(Police.texte(15, .medium))
                            .foregroundStyle(Palette.encre)
                        Text("Garde les invitations reçues sur Google visibles autour de tes tâches.")
                            .font(Police.texte(12))
                            .foregroundStyle(Palette.encre3)
                    }
                    Spacer(minLength: 8)
                    Button {
                        Haptique.selection()
                        changerSource(taches: nil, agenda: nil, relire: !relireGoogle)
                    } label: {
                        Image(systemName: relireGoogle ? "checkmark.circle.fill" : "circle")
                            .font(.system(size: 22))
                            .foregroundStyle(relireGoogle ? Palette.signal : Palette.encre3)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Continuer de lire Google Calendar")
                    .accessibilityValue(relireGoogle ? "Activé" : "Désactivé")
                }
            }

            if let ap = apercuGoogle {
                resumeApercu(
                    compteur: "\(ap.evenementsCount) événement\(ap.evenementsCount > 1 ? "s" : "")"
                        + (ap.recurrentesCount > 0 ? " · \(ap.recurrentesCount) récurrence\(ap.recurrentesCount > 1 ? "s" : "")" : ""),
                    exemples: ap.exemples,
                    message: ap.message
                )
                HStack(spacing: 8) {
                    BoutonA(titre: actionEnCours == "google" ? "Reprise…" : "Reprendre depuis Google",
                            symbole: "arrow.down.doc", principal: sourceAgenda != "remy", hauteur: 44) {
                        executerBascule("google", defaire: false)
                    }
                    if ap.peutDefaire || ap.dejaImporte {
                        BoutonA(titre: "Défaire", symbole: "arrow.uturn.backward", principal: false, hauteur: 44) {
                            executerBascule("google", defaire: true)
                        }
                        .frame(maxWidth: 120)
                    }
                }
                .disabled(actionEnCours != nil)
            }
        }
        .padding(18)
        .carte(rayon: 20)
    }

    // MARK: 3. Horaires par domaine

    private var blocHoraires: some View {
        VStack(alignment: .leading, spacing: 12) {
            enteteBloc("Horaires par domaine", symbole: "clock.badge",
                       sous: "Quand chaque domaine de vie peut recevoir des tâches")

            VStack(spacing: 0) {
                ForEach(Array(horaires.enumerated()), id: \.element.id) { idx, h in
                    Button {
                        Haptique.leger()
                        horaireEdite = h
                    } label: {
                        HStack(spacing: 12) {
                            BadgeDomaine(domaine: h.domaineVie, compact: true)
                            VStack(alignment: .leading, spacing: 2) {
                                Text(h.nom)
                                    .font(Police.texte(15, .medium))
                                    .foregroundStyle(Palette.encre)
                                Text(h.resumePlages)
                                    .font(Police.mono(12))
                                    .foregroundStyle(Palette.encre2)
                            }
                            Spacer(minLength: 6)
                            Image(systemName: "chevron.right")
                                .font(.system(size: 12, weight: .semibold))
                                .foregroundStyle(Palette.encre3)
                        }
                        .padding(.vertical, 10)
                        .frame(minHeight: 50)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    if idx < horaires.count - 1 {
                        Rectangle().fill(Palette.filet).frame(height: 1)
                    }
                }
            }
        }
        .padding(18)
        .carte(rayon: 20)
    }

    // MARK: 4. Abonnement Calendrier (.ics)

    private var blocICS: some View {
        VStack(alignment: .leading, spacing: 12) {
            enteteBloc("Abonnement Calendrier (.ics)", symbole: "link.badge.plus",
                       sous: "Lecture seule dans Calendrier Apple sur iPhone ou Mac")

            if let url = urlICS {
                Text(url)
                    .font(Police.mono(11))
                    .foregroundStyle(Palette.encre2)
                    .lineLimit(2)
                    .padding(10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                HStack(spacing: 8) {
                    BoutonA(titre: "Copier le lien", symbole: "doc.on.doc", principal: true, hauteur: 44) {
                        UIPasteboard.general.string = url
                        Haptique.succes()
                        _ = app.dire("Lien .ics copié dans le presse-papiers.")
                    }
                    BoutonA(titre: "Renouveler la clé", symbole: "key", principal: false, hauteur: 44) {
                        Task { await renouvelerICS() }
                    }
                }
            } else {
                BoutonA(titre: actionEnCours == "ics" ? "Création…" : "Activer le lien d'abonnement .ics",
                        symbole: "link.badge.plus", principal: false, hauteur: 44) {
                    Task { await renouvelerICS() }
                }
            }
        }
        .padding(18)
        .carte(rayon: 20)
    }

    // MARK: 5. Autonomie de Rémy

    private var blocAutonomie: some View {
        VStack(alignment: .leading, spacing: 14) {
            enteteBloc("Autonomie de Rémy", symbole: "slider.horizontal.below.rectangle",
                       sous: "Réglable famille par famille, toujours avec trace et Annuler")

            ForEach(Array(reglesAutonomie.enumerated()), id: \.element.id) { idx, regle in
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        Text(regle.titre)
                            .font(Police.texte(15, .semibold))
                            .foregroundStyle(Palette.encre)
                        Spacer()
                        if regle.verrouilleParLaTour == true {
                            Text("Verrouillé")
                                .font(Police.mono(11, .medium))
                                .foregroundStyle(Palette.encre3)
                        }
                    }
                    Text(regle.description)
                        .font(Police.texte(13))
                        .foregroundStyle(Palette.encre2)
                        .fixedSize(horizontal: false, vertical: true)
                    HStack(spacing: 6) {
                        ForEach([(0, "Observer"), (1, "Petits gestes"), (2, "Organiser")], id: \.0) { niv, lib in
                            let sel = regle.niveau == niv
                            Button {
                                guard regle.verrouilleParLaTour != true else { return }
                                Haptique.selection()
                                reglesAutonomie[idx].niveau = niv
                                Task { await sauvegarderAutonomie() }
                            } label: {
                                Text(lib)
                                    .font(Police.texte(12, .semibold))
                                    .foregroundStyle(sel ? Palette.fond : Palette.encre)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(sel ? Palette.encre : Palette.fond2,
                                                in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }
                            .buttonStyle(Appui())
                            .disabled(regle.verrouilleParLaTour == true)
                            .accessibilityAddTraits(sel ? .isSelected : [])
                        }
                    }
                }
                if idx < reglesAutonomie.count - 1 {
                    Rectangle().fill(Palette.filet).frame(height: 1).padding(.vertical, 2)
                }
            }
        }
        .padding(18)
        .carte(rayon: 20)
    }

    // MARK: Composants visuels internes

    private func enteteBloc(_ titre: String, symbole: String, sous: String) -> some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: symbole)
                .font(.system(size: 18, weight: .semibold))
                .foregroundStyle(Palette.signal)
                .frame(width: 26, height: 26)
            VStack(alignment: .leading, spacing: 2) {
                Text(titre)
                    .font(Police.titre(19))
                    .foregroundStyle(Palette.encre)
                Text(sous)
                    .font(Police.texte(13))
                    .foregroundStyle(Palette.encre2)
            }
        }
    }

    private func piluleChoix(_ titre: String, actif: Bool, action: @escaping () -> Void) -> some View {
        Button {
            guard !actif, actionEnCours == nil else { return }
            Haptique.selection()
            action()
        } label: {
            Text(titre)
                .font(Police.texte(14, .semibold))
                .foregroundStyle(actif ? Palette.fond : Palette.encre)
                .padding(.horizontal, 10)
                .frame(maxWidth: .infinity, minHeight: 44)
                .background(actif ? Palette.encre : Palette.fond2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
        .buttonStyle(Appui())
        .accessibilityAddTraits(actif ? .isSelected : [])
    }

    private func resumeApercu(compteur: String, exemples: [String], message: String?) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text("Aperçu en lecture seule : " + compteur)
                .font(Police.mono(12, .semibold))
                .foregroundStyle(Palette.encre)
            if !exemples.isEmpty {
                Text(exemples.prefix(3).joined(separator: " · "))
                    .font(Police.texte(12))
                    .foregroundStyle(Palette.encre2)
                    .lineLimit(2)
            }
            if let message, !message.isEmpty {
                Text(message)
                    .font(Police.texte(12))
                    .foregroundStyle(Palette.encre3)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Palette.fond2, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
    }

    // MARK: Chargement & Actions réseau

    private func chargerTout() async {
        chargement = true
        defer { chargement = false }
        async let r = try? app.api.reglages()
        async let m = try? app.api.apercuBascule("motion")
        async let g = try? app.api.apercuBascule("google")
        async let h = try? app.api.horairesNommes()
        async let a = try? app.api.autonomie()
        let (luR, luM, luG, luH, luA) = await (r, m, g, h, a)
        if let luR { reglages = luR }
        if let luM { apercuMotion = luM }
        if let luG { apercuGoogle = luG }
        if let luH, !luH.isEmpty { horaires = luH }
        if let luA, !luA.isEmpty { reglesAutonomie = luA }
    }

    private func changerSource(taches: String?, agenda: String?, relire: Bool?) {
        actionEnCours = "source"
        Task {
            defer { actionEnCours = nil }
            do {
                reglages = try await app.api.changerSourcesPlanning(sourceTaches: taches, sourceAgenda: agenda, relireGoogle: relire)
                Haptique.succes()
                _ = app.dire("Réglage enregistré sur ta tour.")
                await app.tableau.charger(frais: true)
                await app.studio.charger()
            } catch {
                Haptique.erreur()
                _ = app.dire("Changement refusé : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            }
        }
    }

    private func executerBascule(_ source: String, defaire: Bool) {
        actionEnCours = source
        Haptique.moyen()
        Task {
            defer { actionEnCours = nil }
            do {
                let retour = defaire ? try await app.api.defaireBascule(source) : try await app.api.lancerBascule(source)
                let frais = try? await app.api.apercuBascule(source)
                if source == "motion" { apercuMotion = frais ?? retour } else { apercuGoogle = frais ?? retour }
                reglages = try? await app.api.reglages()
                Haptique.succes()
                _ = app.dire(retour.message ?? (defaire ? "Reprise annulée : source précédente restaurée." : "Reprise terminée dans Rémy."))
                await app.chargerTout(frais: true)
            } catch {
                Haptique.erreur()
                _ = app.dire("Bascule impossible : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
            }
        }
    }

    private func sauvegarderHoraires() async {
        do {
            horaires = try await app.api.enregistrerHorairesNommes(horaires)
            _ = app.dire("Horaires mis à jour : Rémy recalcule le plan.")
            await app.studio.charger()
            await app.tableau.charger()
        } catch {
            Haptique.erreur()
            _ = app.dire("Horaires non enregistrés : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
        }
    }

    private func renouvelerICS() async {
        actionEnCours = "ics"
        defer { actionEnCours = nil }
        do {
            let cle = try await app.api.renouvelerCleICS()
            if var r = reglages {
                r.agendaIcsCle = cle.cle
                r.agendaIcsUrl = cle.url
                reglages = r
            } else {
                reglages = try? await app.api.reglages()
            }
            Haptique.succes()
            _ = app.dire("Nouveau lien .ics prêt.")
        } catch {
            Haptique.erreur()
            _ = app.dire("Lien .ics indisponible : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
        }
    }

    private func sauvegarderAutonomie() async {
        do {
            reglesAutonomie = try await app.api.enregistrerAutonomie(reglesAutonomie)
            _ = app.dire("Niveau d'autonomie enregistré.")
        } catch {
            Haptique.erreur()
            _ = app.dire("Autonomie non enregistrée : \((error as? LocalizedError)?.errorDescription ?? "erreur").")
        }
    }
}

// MARK: - Feuille d'édition d'un horaire nommé

private struct EditeurHoraireNommeFeuille: View {
    @Environment(\.dismiss) private var fermer
    let horaire: HoraireNomme
    let sauvegarder: (HoraireNomme) -> Void

    @State private var debut: Date
    @State private var fin: Date
    @State private var jours: Set<Int>

    init(horaire: HoraireNomme, sauvegarder: @escaping (HoraireNomme) -> Void) {
        self.horaire = horaire
        self.sauvegarder = sauvegarder
        let premiere = horaire.plages.first ?? HoraireNomme.Plage()
        _debut = State(initialValue: Self.dateDepuis(premiere.debut, defautH: 9))
        _fin = State(initialValue: Self.dateDepuis(premiere.fin, defautH: 18))
        _jours = State(initialValue: Set(premiere.jours.map { $0 == 0 ? 7 : $0 }))
    }

    var body: some View {
        let nomsJours = [(1, "L"), (2, "M"), (3, "M"), (4, "J"), (5, "V"), (6, "S"), (7, "D")]
        NavigationStack {
            Form {
                Section("Jours actifs") {
                    HStack(spacing: 6) {
                        ForEach(nomsJours, id: \.0) { num, lettre in
                            let actif = jours.contains(num)
                            Button {
                                Haptique.selection()
                                if actif && jours.count > 1 { jours.remove(num) } else { jours.insert(num) }
                            } label: {
                                Text(lettre)
                                    .font(Police.mono(14, .semibold))
                                    .foregroundStyle(actif ? Palette.fond : Palette.encre)
                                    .frame(maxWidth: .infinity, minHeight: 44)
                                    .background(actif ? Palette.domaine(horaire.domaineVie) : Palette.fond2, in: Circle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
                Section("Plage principale") {
                    DatePicker("Début", selection: $debut, displayedComponents: .hourAndMinute)
                    DatePicker("Fin", selection: $fin, displayedComponents: .hourAndMinute)
                }
            }
            .listeAtelier()
            .navigationTitle(horaire.nom)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Annuler") { fermer() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Enregistrer") {
                        var copie = horaire
                        let plage = HoraireNomme.Plage(jours: jours.sorted(),
                                                       debut: Self.heureTexte(debut),
                                                       fin: Self.heureTexte(fin))
                        if copie.plages.isEmpty { copie.plages = [plage] } else { copie.plages[0] = plage }
                        sauvegarder(copie)
                        fermer()
                    }
                }
            }
        }
        .presentationDetents([.medium])
    }

    private static func dateDepuis(_ hhmm: String, defautH: Int) -> Date {
        let morceaux = hhmm.split(separator: ":").compactMap { Int($0) }
        let h = morceaux.first ?? defautH
        let m = morceaux.count > 1 ? morceaux[1] : 0
        return Format.calendrier.date(bySettingHour: h, minute: m, second: 0, of: Date()) ?? Date()
    }

    private static func heureTexte(_ d: Date) -> String {
        let h = Format.calendrier.component(.hour, from: d)
        let m = Format.calendrier.component(.minute, from: d)
        return String(format: "%02d:%02d", h, m)
    }
}
