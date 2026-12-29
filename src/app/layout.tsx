import type { Metadata } from "next";
import "./globals.css";

export const metadata: Metadata = {
  title: "Pari · Prédictions football multi-marchés",
  description: "Prédictions football multi-marchés : marché + modèle statistique, consensus de sources, value bets.",
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="fr">
      <body>
        <header className="topbar">
          <a href="/" className="brand">Pari</a>
          <span className="tagline">Prédictions multi-marchés · marché + modèle</span>
        </header>
        <main className="container">{children}</main>
        <footer className="footer">
          <p>
            <strong>18+ · Jeu responsable.</strong> Parier comporte des risques : endettement, isolement,
            dépendance. Outil d'information statistique, pas un conseil de pari. Aucune donnée personnelle
            collectée. Jouez de manière responsable.
          </p>
        </footer>
      </body>
    </html>
  );
}
