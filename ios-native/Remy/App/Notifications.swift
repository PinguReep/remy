import CoreLocation
import Foundation
import UserNotifications
import RemyCore

/// Les rappels sonnent sur l'iPhone (D14 : notifications locales, calculées
/// ici, sans service de plus). La permission est demandée au premier rappel
/// daté, jamais au lancement.
@MainActor
enum Notifications {
    private static let prefixe = ActionRappel.prefixe
    private static let prefixeAgenda = "rdv-agenda-"

    /// Les actions des rappels, déclarées à iOS une fois au lancement.
    static func declarerActions() {
        let symboles: [ActionRappel: String] = [.fait: "checkmark", .dansUneHeure: "clock", .demain: "sunrise"]
        let actions = ActionRappel.allCases.map { a in
            UNNotificationAction(identifier: a.rawValue, title: a.libelle, options: [],
                                 icon: UNNotificationActionIcon(systemImageName: symboles[a] ?? "bell"))
        }
        let categorie = UNNotificationCategory(identifier: ActionRappel.categorie, actions: actions, intentIdentifiers: [], options: [])
        // Une alerte avant l'échéance (la veille, le matin…) : « Fait » seul —
        // « Dans 1 h » y déplacerait le rendez-vous lui-même.
        let alerte = UNNotificationCategory(identifier: ActionRappel.categorieAlerte, actions: actions.filter { $0.identifier == ActionRappel.fait.rawValue },
                                            intentIdentifiers: [], options: [])
        // Toutes les catégories de l'app, en une fois (iOS remplace l'ensemble) :
        // les rappels et les propositions qui attendent (Oui, Plus tard).
        UNUserNotificationCenter.current().setNotificationCategories([categorie, alerte, NotificationsPropositions.categorieNotification])
    }

    /// Demande la permission (une fois) ; rend vrai si les rappels peuvent sonner.
    @discardableResult
    static func demander() async -> Bool {
        let centre = UNUserNotificationCenter.current()
        let r = await centre.notificationSettings()
        switch r.authorizationStatus {
        case .authorized, .provisional, .ephemeral: return true
        case .denied: return false
        default: return (try? await centre.requestAuthorization(options: [.alert, .sound, .badge])) ?? false
        }
    }

    /// Sans rien demander : Sam a-t-il refusé les notifications de Rémy dans iOS ?
    static func refusees() async -> Bool {
        let r = await UNUserNotificationCenter.current().notificationSettings()
        return r.authorizationStatus == .denied
    }

    /// iOS surveille 20 lieux par app au plus.
    static let lieuxMax = 20

    /// Reprogramme ce qui doit sonner (iOS garde 64 notifications au plus) :
    /// les rappels qui attendent un lieu, les prochains rendez-vous de l'agenda
    /// Rémy, puis les sonneries de rappels les plus proches.
    static func planifier(_ rappels: [Rappel], rendezVousAgenda: [ElementJour] = []) async {
        let centre = UNUserNotificationCenter.current()
        let r = await centre.notificationSettings()
        guard [.authorized, .provisional, .ephemeral].contains(r.authorizationStatus) else { return }
        let anciens = await centre.pendingNotificationRequests().map(\.identifier)
            .filter { $0.hasPrefix(prefixe) || $0.hasPrefix(prefixeAgenda) }
        centre.removePendingNotificationRequests(withIdentifiers: anciens)
        let maintenant = Date()
        // « En arrivant », « en partant » : iOS déclenche lui-même, app fermée,
        // et le redit à chaque passage tant que le rappel n'est pas fait.
        let surPlace = Array(rappels.filter { !$0.fait && $0.lieu != nil }.prefix(lieuxMax))
        for rappel in surPlace {
            guard let lieu = rappel.lieu else { continue }
            let region = CLCircularRegion(center: CLLocationCoordinate2D(latitude: lieu.lat, longitude: lieu.lon),
                                          radius: lieu.rayonSurveille, identifier: prefixe + rappel.id)
            region.notifyOnEntry = lieu.arrivee
            region.notifyOnExit = !lieu.arrivee
            let contenu = contenuRappel(rappel.corpsNotification)
            contenu.subtitle = lieu.libelle
            let requete = UNNotificationRequest(identifier: prefixe + rappel.id + Rappel.suffixeLieu, content: contenu,
                                                trigger: UNLocationNotificationTrigger(region: region, repeats: true))
            try? await centre.add(requete)
        }
        // Prochains rendez-vous de l'agenda (jusqu'à 12 dans le budget de 64, 15 min avant).
        var vusRDV: Set<String> = []
        let prochainsRDV = rendezVousAgenda
            .filter { $0.estRendezVous && $0.fait != true && $0.debut.date > maintenant }
            .sorted { $0.debut < $1.debut }
            .filter { vusRDV.insert($0.id).inserted }
            .prefix(12)
        var nbRDV = 0
        for rdv in prochainsRDV {
            let quinzeAvant = rdv.debut.date.addingTimeInterval(-15 * 60)
            let declenchement = quinzeAvant > maintenant ? quinzeAvant : rdv.debut.date
            guard declenchement > maintenant else { continue }
            let contenu = UNMutableNotificationContent()
            contenu.title = rdv.titre
            contenu.body = quinzeAvant > maintenant
                ? "Dans 15 min (\(Format.heure(rdv.debut)))" + (rdv.lieu.map { $0.isEmpty ? "" : " · \($0)" } ?? "")
                : "Maintenant (\(Format.heure(rdv.debut)))"
            contenu.sound = .default
            contenu.userInfo = ["lien": LienRemy.onglet(.aujourdhui).url.absoluteString]
            contenu.threadIdentifier = "agenda"
            let quand = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: declenchement)
            let req = UNNotificationRequest(identifier: prefixeAgenda + rdv.id, content: contenu,
                                            trigger: UNCalendarNotificationTrigger(dateMatching: quand, repeats: false))
            try? await centre.add(req)
            nbRDV += 1
        }
        // La place du rendez-vous quotidien (8) reste libre : 54 au total partagés entre lieux, RDV et rappels.
        var toutes: [(id: String, sonnerie: SonnerieRappel)] = []
        for rappel in rappels {
            for sonnerie in rappel.sonneries(apres: maintenant) { toutes.append((id: rappel.id, sonnerie: sonnerie)) }
        }
        toutes.sort { $0.sonnerie.date < $1.sonnerie.date }
        for s in toutes.prefix(max(0, 54 - surPlace.count - nbRDV)) {
            let quand = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: s.sonnerie.date)
            let contenu = contenuRappel(s.sonnerie.corps, alerte: !s.sonnerie.suffixe.isEmpty)
            let requete = UNNotificationRequest(identifier: prefixe + s.id + s.sonnerie.suffixe, content: contenu,
                                                trigger: UNCalendarNotificationTrigger(dateMatching: quand, repeats: false))
            try? await centre.add(requete)
        }
    }

    private static func contenuRappel(_ corps: String, alerte: Bool = false) -> UNMutableNotificationContent {
        let contenu = UNMutableNotificationContent()
        contenu.title = "Rappel"
        contenu.body = corps
        contenu.sound = .default
        // « Fait », « Dans 1 h », « Demain » sous la notification (24/10) ;
        // « Fait » seul sous une alerte avant l'échéance.
        contenu.categoryIdentifier = alerte ? ActionRappel.categorieAlerte : ActionRappel.categorie
        return contenu
    }

    // MARK: Le rendez-vous quotidien (24/10)

    /// Jours programmés d'avance : au-delà, il faut que l'app (ou iOS en
    /// arrière-plan) ait relu la tour.
    static let joursRituel = 4

    /// Reprogramme le briefing du matin et le bilan du soir aux heures
    /// choisies. Chaque notification porte le contenu préparé pour SON jour ;
    /// sans contenu pour ce jour-là, elle invite à ouvrir Rémy plutôt que
    /// d'inventer. Rien si c'est coupé ou si iOS refuse les notifications.
    static func planifierRituel(_ r: RituelTour?, prepareA: Date?, reglages: ReglagesRituel) async {
        let centre = UNUserNotificationCenter.current()
        centre.removePendingNotificationRequests(withIdentifiers: idsRituel)
        let etat = await centre.notificationSettings()
        guard [.authorized, .provisional, .ephemeral].contains(etat.authorizationStatus) else { return }
        let maintenant = Date()
        if reglages.matin {
            for (i, quand) in Rituel.prochains(minutes: reglages.heureMatin, apres: maintenant, nombre: joursRituel).enumerated() {
                let b = r.flatMap { Rituel.briefing(pour: quand, dans: $0) }
                let n = Rituel.notificationMatin(b, prepareA: prepareA, declenchement: quand)
                await ajouter(centre, id: "rituel-matin-\(i)", titre: n.titre, sousTitre: n.sousTitre, corps: n.corps, quand: quand, quoi: "matin")
            }
        }
        if reglages.soir {
            for (i, quand) in Rituel.prochains(minutes: reglages.heureSoir, apres: maintenant, nombre: joursRituel).enumerated() {
                let n = Rituel.notificationSoir(r?.soir, prepareA: prepareA, declenchement: quand)
                await ajouter(centre, id: "rituel-soir-\(i)", titre: n.titre, sousTitre: nil, corps: n.corps, quand: quand, quoi: "soir")
            }
        }
    }

    private static var idsRituel: [String] {
        (0..<joursRituel).flatMap { ["rituel-matin-\($0)", "rituel-soir-\($0)"] }
    }

    /// Déconnecté (ou jeton révoqué) : plus rien de personnel ne sonne ni ne
    /// reste affiché ; la reconnexion reprogramme.
    static func oublierRituel() {
        let centre = UNUserNotificationCenter.current()
        centre.removePendingNotificationRequests(withIdentifiers: idsRituel)
        centre.removeDeliveredNotifications(withIdentifiers: idsRituel)
        Task {
            let idsRDV = await centre.pendingNotificationRequests().map(\.identifier).filter { $0.hasPrefix(prefixeAgenda) }
            centre.removePendingNotificationRequests(withIdentifiers: idsRDV)
        }
    }

    private static func ajouter(_ centre: UNUserNotificationCenter, id: String, titre: String, sousTitre: String?,
                                corps: String, quand: Date, quoi: String) async {
        let contenu = UNMutableNotificationContent()
        contenu.title = titre
        if let sousTitre { contenu.subtitle = sousTitre }
        contenu.body = corps
        contenu.sound = .default
        contenu.userInfo = ["rituel": quoi]
        contenu.threadIdentifier = "rituel"
        let composantes = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: quand)
        let requete = UNNotificationRequest(identifier: id, content: contenu,
                                            trigger: UNCalendarNotificationTrigger(dateMatching: composantes, repeats: false))
        try? await centre.add(requete)
    }
}

extension Notification.Name {
    /// Un toucher sur la notification d'un rappel : Projets › Rappels.
    static let remyOuvrirRappels = Notification.Name("remy.ouvrirRappels")
}

/// Les réponses à une notification de rappel (24/10). « Fait », « Dans 1 h »
/// et « Demain » s'appliquent sans ouvrir l'app (iOS la lance en arrière-plan) :
/// le carnet de l'iPhone change, la file part vers la tour, les notifications
/// sont reprogrammées. Un toucher ouvre Projets › Rappels.
/// Seul délégué des notifications de l'app : il sert aussi le rendez-vous
/// quotidien (briefing du matin, bilan du soir : `userInfo["rituel"]`) et les
/// propositions qui attendent (`NotificationProposition`).
final class DelegueNotifications: NSObject, UNUserNotificationCenterDelegate {
    static let partage = DelegueNotifications()
    weak var app: AppModel?
    /// Touchée avant que l'interface soit prête (app lancée par la notification).
    var rappelsEnAttente = false

    /// Au premier plan aussi, le rappel s'affiche (sans délégué, iOS le taisait),
    /// comme le briefing à l'heure dite, app ouverte.
    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
        completionHandler([.banner, .list, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler completionHandler: @escaping () -> Void) {
        // Une proposition qui attendait (règles, nuit) : Oui, Plus tard, ou le fil.
        if NotificationProposition.est(response.notification) {
            let action = response.actionIdentifier
            let info = response.notification.request.content.userInfo
            Task { @MainActor in
                _ = await NotificationsPropositions.repondre(action: action, info: info)
                completionHandler()
            }
            return
        }
        // Le rendez-vous quotidien : « matin » (Briefing) ou « soir » (Bilan).
        if let quoi = response.notification.request.content.userInfo["rituel"] as? String {
            Task { @MainActor in RouteRituel.partagee.demande = quoi }
            completionHandler()
            return
        }
        // Un rendez-vous de l'agenda : ouvre son lien profond remy://aujourdhui.
        if let lien = response.notification.request.content.userInfo["lien"] as? String, let url = URL(string: lien) {
            Task { @MainActor in _ = self.app?.ouvrir(url) }
            completionHandler()
            return
        }
        let id = response.notification.request.identifier
        let action = response.actionIdentifier
        Task { @MainActor in
            await self.traiter(id: id, action: action)
            completionHandler()
        }
    }

    @MainActor
    private func traiter(id: String, action: String) async {
        guard let rappel = ActionRappel.rappel(dansNotification: id) else { return }
        if let a = ActionRappel(rawValue: action) {
            guard let app, app.carnet.depuisNotification(id: rappel, fait: a == .fait, quand: a.report()) else { return }
            await Notifications.planifier(app.carnet.rappels)
            await app.carnet.envoyer()
        } else if action == UNNotificationDefaultActionIdentifier {
            app?.onglet = .projets
            rappelsEnAttente = true
            NotificationCenter.default.post(name: .remyOuvrirRappels, object: nil)
        }
    }
}
