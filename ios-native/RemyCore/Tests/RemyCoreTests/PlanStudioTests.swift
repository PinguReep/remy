import XCTest
@testable import RemyCore

/// Tests unitaires du moteur iOS Studio, de la tolérance JSON (épingles,
/// morceaux, raisons, horaires nommés), de la simulation Avant/Après, du
/// soulagement de semaine, du Focus/Domino et de la capture 1 mot.
final class PlanStudioTests: XCTestCase {
    func testEpingleDecodeBoolEtObjet() throws {
        let vrai = try JSONDecoder().decode(EpinglePlan.self, from: Data("true".utf8))
        XCTAssertTrue(vrai.actif)
        XCTAssertNil(vrai.debut)

        let faux = try JSONDecoder().decode(EpinglePlan.self, from: Data("false".utf8))
        XCTAssertFalse(faux.actif)

        let objet = try JSONDecoder().decode(
            EpinglePlan.self,
            from: Data(#"{"debut":"2026-12-01T14:00:00Z","fin":"2026-12-01T15:00:00Z"}"#.utf8)
        )
        XCTAssertTrue(objet.actif)
        XCTAssertNotNil(objet.debut)
        XCTAssertNotNil(objet.fin)
    }

    func testElementJourDecodeChampsPlanificateurRemy() throws {
        let json = #"""
        {
          "type": "tache",
          "id": "t-remy-1",
          "titre": "Finaliser la démo de la boutique",
          "projet": "Boutiques",
          "debut": 1764594000000,
          "fin": 1764598500000,
          "duree": 75,
          "horaire": "travail",
          "epingle": {"debut": 1764594000000, "fin": 1764598500000},
          "etatPlan": "juste",
          "margeMin": 20,
          "echeanceType": "ferme",
          "chunks": [
            {"scheduledStart": 1764594000000, "scheduledEnd": 1764596700000, "index": 1, "total": 2},
            {"scheduledStart": 1764601200000, "scheduledEnd": 1764603000000, "index": 2, "total": 2}
          ],
          "pourquoi": {
            "code": "R1",
            "regle": "echeance_ferme",
            "texte": "Échéance ferme ce soir à 18:00",
            "details": ["Marge restante : 20 min"]
          }
        }
        """#
        let e = try JSONDecoder().decode(ElementJour.self, from: Data(json.utf8))
        XCTAssertTrue(e.estEpingle)
        XCTAssertTrue(e.estSousTension)
        XCTAssertEqual(e.horaire, "travail")
        XCTAssertEqual(e.chunks?.count, 2)
        XCTAssertEqual(e.pourquoi?.texte, "Échéance ferme ce soir à 18:00")
        XCTAssertEqual(DomaineVie.depuis(horaire: e.horaire, projet: e.projet), .travail)
        XCTAssertEqual(TypeEcheance.depuis(e.echeanceType), .ferme)
    }

    func testSimulationAvantApresEtSoulagementDecodent() throws {
        let simJson = #"""
        {
          "ok": true,
          "avantApres": {
            "tientEcheancesFermes": true,
            "resume": "1 tâche glisse de 15 min ; tes échéances fermes tiennent.",
            "deplaces": [
              {"id": "t2", "titre": "Relire le contrat de Hugo", "avantDebut": 1764597600000, "apresDebut": 1764598500000, "deltaMin": 15}
            ],
            "risquesNouveaux": []
          }
        }
        """#
        let sim = try JSONDecoder().decode(AvantApresPlan.self, from: Data(simJson.utf8))
        XCTAssertTrue(sim.tientEcheancesFermes)
        XCTAssertEqual(sim.deplaces.count, 1)
        XCTAssertEqual(sim.deplaces.first?.titre, "Relire le contrat de Hugo")

        let soulJson = #"""
        {
          "surcharge": true,
          "manqueMin": 75,
          "scenarios": [
            {"id": "s-a", "etiquette": "A", "titre": "Glisser le souple", "description": "Garde le ferme.", "effets": ["Contrat → demain"], "gainMin": 75}
          ],
          "vieillesTaches": [{"id": "v1", "titre": "Trier les factures"}]
        }
        """#
        let soul = try JSONDecoder().decode(PlanSoulagement.self, from: Data(soulJson.utf8))
        XCTAssertTrue(soul.surcharge)
        XCTAssertEqual(soul.manqueMin, 75)
        XCTAssertEqual(soul.scenarios.first?.etiquette, "A")
        XCTAssertEqual(soul.vieillesTaches.count, 1)
    }

    func testCaptureUnMotCourses() {
        XCTAssertEqual(GenreCapture.deviner("tomates"), .liste)
        XCTAssertEqual(GenreCapture.deviner("Lait"), .liste)
        XCTAssertEqual(GenreCapture.deviner("courses : pain au levain"), .liste)
        XCTAssertEqual(GenreCapture.articles("courses : pain au levain"), ["pain au levain"])
        // Les cas existants ne bougent pas.
        XCTAssertEqual(GenreCapture.deviner("Appeler le garage"), .tache)
        XCTAssertEqual(GenreCapture.deviner("Un clip en noir pour le prochain son"), .idee)
    }
}
