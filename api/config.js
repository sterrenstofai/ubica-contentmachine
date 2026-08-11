/**
 * Sterrenstof Trendradar — /api/config
 *
 * Vertelt de pagina in welke omgeving hij draait. Hierdoor is er één codebase
 * met twee Vercel-projecten die alleen in environment variables verschillen:
 * niets in de HTML hoeft per omgeving te worden aangepast, en de twee kunnen
 * dus niet uit elkaar lopen.
 *
 * Deze route heeft GEEN toegangscode nodig, want de pagina moet zich kunnen
 * branden voordat iemand is ingelogd. Er komt daarom bewust niets gevoeligs
 * uit: alleen een merknaam en een klant-id. Sleutels, kosten, klantgegevens en
 * instellingen zitten hier niet in en horen hier ook nooit in te komen.
 *
 * Environment variables (allemaal optioneel):
 *   MERK_NAAM      koptekst en browsertabel, bijv. "Ubica Contentmachine"
 *   MERK_TAG       kleine tekst naast de titel, bijv. "CONTENT"
 *   ENKELE_KLANT   klant-id waaraan deze omgeving vastzit, bijv. "cUbica".
 *                  Leeg = alle klanten (de bureau-omgeving).
 *   REVIEW_KEY     alleen om te melden of goedkeuring door de klant aanstaat
 */

module.exports = async (req, res) => {
  res.setHeader("Content-Type", "application/json");
  res.setHeader("Cache-Control", "public, max-age=60");

  return res.status(200).json({
    naam: String(process.env.MERK_NAAM || "").trim() || null,
    tag: String(process.env.MERK_TAG || "").trim() || null,
    enkeleKlant: String(process.env.ENKELE_KLANT || "").trim(),
    reviewActief: !!String(process.env.REVIEW_KEY || "").trim(),
    autopilotAan: String(process.env.CRON_ENABLED || "1").trim() !== "0",
  });
};
